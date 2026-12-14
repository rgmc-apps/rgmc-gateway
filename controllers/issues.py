import re
import requests
from flask import Blueprint, request, jsonify, current_app, render_template

from config import SUPABASE_URL, SUPABASE_SERVICE_KEY
from services.supabase import supabase_req, resolve_action_names
from services.guards import _require_admin, _require_dept_head, _require_issue_access
from services.shift import shift_age_days, fetch_shift_map
from services.email import send_report_email, send_issue_resolved_email, send_issue_assigned_email, send_helpdesk_email, send_helpdesk_confirmation_email, send_issue_promoted_to_epic_email, send_issue_promoted_to_dev_email, send_issue_promoted_to_task_email, send_issue_comment_email
from services.auto_assign import apply_auto_assignment
from services.common_fix_match import apply_common_fix_match
from services.form_validation import clean_line, clean_multiline, is_valid_email, is_valid_phone, validate_attachment

issues_bp = Blueprint("issues", __name__)


def _cascade_linked_resolution(issue_id: str, issue: dict, patch: dict,
                               admin_username: str, new_status: str) -> None:
    """Cascade resolution + comment to all directly linked issues (both link directions)."""
    from datetime import datetime, timezone

    # Outgoing links: issues this issue explicitly links to
    outgoing_ids = list(issue.get("linked_issue_ids") or [])

    # Reverse links: issues whose linked_issue_ids contain this issue
    reverse_ids = []
    try:
        rev_rows = supabase_req("GET", "/issues", params={
            "linked_issue_ids": f"cs.{{{issue_id}}}",
            "select":           "id,status",
        })
        reverse_ids = [r["id"] for r in (rev_rows or [])]
    except Exception as exc:
        current_app.logger.warning("cascade: reverse link lookup failed: %s", exc)

    # Also catch legacy single-field reverse links
    try:
        leg_rows = supabase_req("GET", "/issues", params={
            "linked_issue_id": f"eq.{issue_id}",
            "select":          "id,status",
        })
        for r in (leg_rows or []):
            if r["id"] not in reverse_ids:
                reverse_ids.append(r["id"])
    except Exception as exc:
        current_app.logger.warning("cascade: legacy reverse link lookup failed: %s", exc)

    all_linked = list(set(outgoing_ids + reverse_ids) - {issue_id})
    if not all_linked:
        return

    resolution_notes = (patch.get("resolution_notes") or "").strip()
    resolver_name    = (patch.get("resolved_by") or "").strip()
    resolver_display = resolver_name or admin_username
    resolved_at      = patch.get("resolved_at") or datetime.now(timezone.utc).isoformat()
    plain_notes      = _strip_html(resolution_notes)

    origin_ticket = issue.get("ticket_number") or issue_id[:8]
    comment_text  = f"Resolved by {resolver_display} (cascaded from linked issue #{origin_ticket})."
    if plain_notes:
        comment_text += f"\n\nResolution Notes:\n{plain_notes}"

    resolution_patch = {
        "status":           new_status,
        "resolution_notes": resolution_notes or f"Resolved along with linked issue #{origin_ticket}.",
        "resolved_by":      resolver_name or admin_username,
        "resolved_at":      resolved_at,
    }

    for linked_id in all_linked:
        try:
            rows = supabase_req("GET", "/issues", params={
                "id":     f"eq.{linked_id}",
                "select": "id,status,email,employee_name,ticket_number,site_name,dev_item_id,task_id,user_task_id",
            })
            if not rows:
                continue
            linked = rows[0]

            if linked.get("status") in ("resolved", "closed"):
                continue

            supabase_req("PATCH", "/issues", data=resolution_patch,
                         params={"id": f"eq.{linked_id}"})

            supabase_req("POST", "/issue_comments", data={
                "issue_id": linked_id,
                "username": admin_username,
                "comment":  comment_text,
            }, extra_headers={"Prefer": "return=representation"})

            try:
                send_issue_resolved_email(
                    linked, resolution_notes, resolver_display, new_status,
                )
            except Exception as exc:
                current_app.logger.warning("cascade: resolved email failed for %s: %s", linked_id, exc)

        except Exception as exc:
            current_app.logger.warning("cascade: failed to resolve linked issue %s: %s", linked_id, exc)


def _check_outage(issue: dict) -> None:
    """Detect if a new issue triggers an outage (2+ issues, same site + error_code)."""
    from datetime import datetime, timezone
    site_name  = (issue.get("site_name") or "").strip()
    error_code = (issue.get("error_code") or "").strip()
    if not site_name or not error_code:
        return
    try:
        matching = supabase_req("GET", "/issues", params={
            "site_name":  f"eq.{site_name}",
            "error_code": f"eq.{error_code}",
            "status":     "not.in.(resolved,closed)",
            "select":     "id",
        })
        if not matching or len(matching) < 2:
            return

        issue_ids   = [r["id"] for r in matching]
        issue_count = len(matching)

        existing = supabase_req("GET", "/outages", params={
            "site_name":  f"eq.{site_name}",
            "error_code": f"eq.{error_code}",
            "status":     "in.(open,ongoing)",
            "select":     "*",
            "limit":      "1",
        })

        now_iso = datetime.now(timezone.utc).isoformat()

        if existing:
            outage = existing[0]
            patch  = {
                "issue_ids":  issue_ids,
                "status":     "ongoing",
                "updated_at": now_iso,
            }
            if outage["notification_count"] < 2:
                patch["notification_count"] = outage["notification_count"] + 1
                supabase_req("PATCH", "/outages", data=patch,
                             params={"id": f"eq.{outage['id']}"})
                outage = {**outage, **patch}
            else:
                supabase_req("PATCH", "/outages", data=patch,
                             params={"id": f"eq.{outage['id']}"})
                return
        else:
            rows = supabase_req("POST", "/outages", data={
                "site_name":          site_name,
                "error_code":         error_code,
                "status":             "open",
                "issue_ids":          issue_ids,
                "notification_count": 1,
            }, extra_headers={"Prefer": "return=representation"})
            if not rows:
                return
            outage = rows[0]

        try:
            admin_rows = supabase_req("GET", "/users", params={
                "or":     "(is_admin.eq.true,is_management.eq.true)",
                "select": "email,first_name,last_name",
            })
            admin_emails = [r["email"] for r in (admin_rows or []) if r.get("email")]
            if admin_emails:
                from services.email import send_outage_email
                send_outage_email(outage, admin_emails, issue_count)
        except Exception as exc:
            current_app.logger.warning("Outage email notification failed: %s", exc)

        try:
            from services.it_bot import notify_outage_detected
            notify_outage_detected(outage, issue_count)
        except Exception as exc:
            current_app.logger.warning("Outage IT bot notification failed: %s", exc)

    except Exception as exc:
        current_app.logger.error("_check_outage failed: %s", exc)


def _strip_html(text):
    """Strip HTML tags from rich-editor content, returning plain text."""
    if not text:
        return ''
    clean = re.sub(r'<[^>]+>', ' ', text)
    return re.sub(r'\s+', ' ', clean).strip()


def _issue_email_action_token(issue_id: str) -> str | None:
    """(Re)issue the token that lets the current assignee resolve/comment on
    this issue straight from the assignment email, with no gateway login.
    Called every time an issue is (re)assigned, so a stale link from a prior
    assignment stops matching once a new token overwrites it."""
    import uuid
    token = uuid.uuid4().hex
    try:
        supabase_req("PATCH", "/issues", data={"email_action_token": token}, params={"id": f"eq.{issue_id}"})
    except Exception as exc:
        current_app.logger.warning("_issue_email_action_token failed for %s: %s", issue_id, exc)
        return None
    return token


def _upload_issue_attachment(issue_id: str, index: int, filename: str, data: bytes, content_type: str) -> str | None:
    safe_name = re.sub(r"[^a-zA-Z0-9.\-_]", "_", filename)
    path      = f"{issue_id}/{index}_{safe_name}"
    url       = f"{SUPABASE_URL.rstrip('/')}/storage/v1/object/issue-attachments/{path}"
    try:
        resp = requests.put(
            url,
            headers={
                "apikey":        SUPABASE_SERVICE_KEY,
                "Authorization": f"Bearer {SUPABASE_SERVICE_KEY}",
                "Content-Type":  content_type or "application/octet-stream",
                "x-upsert":      "true",
            },
            data=data,
            timeout=30,
        )
        resp.raise_for_status()
        return f"{SUPABASE_URL.rstrip('/')}/storage/v1/object/public/issue-attachments/{path}"
    except Exception as exc:
        current_app.logger.error("Attachment upload failed: %s", exc)
        return None


def _submit_issue():
    _raw_dept_id = request.form.get("request_to_department_id", "").strip()
    form_data = {
        "employee_name":            request.form.get("employee_name", "").strip(),
        "company_name":             request.form.get("company_name", "").strip(),
        "viber_number":             request.form.get("viber_number", "").strip(),
        "email":                    request.form.get("email", "").strip(),
        "department":               request.form.get("department", "").strip(),
        "site_name":                request.form.get("site_name", "").strip(),
        "description":              request.form.get("description", "").strip(),
        "title":                    request.form.get("title", "").strip() or None,
        "error_code":               request.form.get("error_code", "").strip() or None,
        "user_payload":             request.form.get("user_payload", "").strip() or None,
        "request_category":         request.form.get("request_category", "").strip() or None,
        "business_impact":          request.form.get("business_impact", "").strip() or None,
        "urgency":                  request.form.get("urgency", "").strip() or None,
        "priority":                 request.form.get("priority", "").strip() or None,
        "request_to_department_id": int(_raw_dept_id) if _raw_dept_id.isdigit() else None,
    }

    required = ["employee_name", "company_name", "viber_number", "email", "site_name", "description"]
    missing  = [k.replace("_", " ").title() for k in required if not form_data[k]]
    if missing:
        return jsonify({"success": False, "error": f"Missing: {', '.join(missing)}"}), 400

    raw_files = []
    for f in request.files.getlist("attachments"):
        if f and f.filename:
            raw_files.append({
                "filename":     f.filename,
                "content_type": f.content_type or "application/octet-stream",
                "data":         f.read(),
            })
    raw_files = raw_files[:5]

    issue_id: str | None = None
    ticket_number: str | None = None
    attachment_urls: list[str] = []
    created_issue: dict | None = None

    if SUPABASE_URL and SUPABASE_SERVICE_KEY:
        try:
            issue_row = {
                "site_name":     form_data["site_name"],
                "employee_name": form_data["employee_name"],
                "company_name":  form_data["company_name"],
                "viber_number":  form_data["viber_number"],
                "email":         form_data["email"],
                "department":    form_data["department"] or "",
                "description":   form_data["description"],
                # The general report-issue form has no type picker — these are
                # always general problem reports, so default to "Incident / Problem".
                "ticket_type":   "incident_problem",
            }
            if form_data["title"]:
                issue_row["title"] = form_data["title"]
            if form_data["error_code"]:
                issue_row["error_code"] = form_data["error_code"]
            if form_data["user_payload"]:
                issue_row["user_payload"] = form_data["user_payload"]
            if form_data["request_category"]:
                issue_row["request_category"] = form_data["request_category"]
            if form_data["business_impact"]:
                issue_row["business_impact"] = form_data["business_impact"]
            if form_data["urgency"]:
                issue_row["urgency"] = form_data["urgency"]
            if form_data["priority"]:
                issue_row["priority"] = form_data["priority"]
            if form_data["request_to_department_id"]:
                issue_row["request_to_department_id"] = form_data["request_to_department_id"]
            rows = supabase_req("POST", "/issues", data=issue_row,
                                extra_headers={"Prefer": "return=representation"})
            if rows:
                created_issue = dict(rows[0])
                issue_id      = created_issue["id"]
                ticket_number = created_issue.get("ticket_number")
        except Exception as exc:
            current_app.logger.error("Issue save failed: %s", exc)

        if issue_id and raw_files:
            for i, f in enumerate(raw_files):
                url = _upload_issue_attachment(issue_id, i, f["filename"], f["data"], f["content_type"])
                if url:
                    attachment_urls.append(url)
            if attachment_urls:
                try:
                    supabase_req("PATCH", "/issues",
                                 data={"attachment_urls": attachment_urls},
                                 params={"id": f"eq.{issue_id}"})
                except Exception as exc:
                    current_app.logger.error("Attachment URL save failed: %s", exc)

    email_attachments = [{"filename": f["filename"], "data": f["data"]} for f in raw_files]
    send_report_email(form_data, email_attachments, ticket_number=ticket_number, issue_id=issue_id)

    if created_issue:
        from services.it_bot import notify_ticket_created
        if attachment_urls:
            created_issue["attachment_urls"] = attachment_urls
        created_issue = apply_auto_assignment(created_issue)
        notify_ticket_created(created_issue)
        _check_outage(created_issue)

    msg = (f"Your report {ticket_number} has been submitted. The IT team will be in touch shortly."
           if ticket_number else
           "Your report has been submitted. The IT team will be in touch shortly.")
    return jsonify({"success": True, "message": msg, "ticket_number": ticket_number})


def _submit_helpdesk_issue():
    _raw_hd_dept_id = request.form.get("request_to_department_id", "").strip()
    form_data = {
        "employee_name":            clean_line(request.form.get("employee_name", ""), 150),
        "email":                    clean_line(request.form.get("email", ""), 254),
        "viber_number":             clean_line(request.form.get("viber_number", ""), 20),
        "company_name":             clean_line(request.form.get("company_name", ""), 150),
        "department":               clean_line(request.form.get("department", ""), 150),
        "anydesk_id":               clean_line(request.form.get("anydesk_id", ""), 9) or None,
        "ticket_type":              clean_line(request.form.get("ticket_type", ""), 50),
        "request_category":         clean_line(request.form.get("request_category", ""), 150),
        "request_subcategory":      clean_line(request.form.get("request_subcategory", ""), 150) or None,
        "request_type_name":        clean_line(request.form.get("request_type_name", ""), 150) or None,
        "business_impact":          clean_line(request.form.get("business_impact", ""), 20) or None,
        "urgency":                  clean_line(request.form.get("urgency", ""), 20) or None,
        "priority":                 clean_line(request.form.get("priority", ""), 10) or None,
        "title":                    clean_line(request.form.get("title", ""), 200) or None,
        "description":              clean_multiline(request.form.get("description", ""), 10000),
        "request_to_department_id": int(_raw_hd_dept_id) if _raw_hd_dept_id.isdigit() else None,
    }

    required = ["employee_name", "email", "viber_number", "company_name",
                "ticket_type", "request_category", "description"]
    missing = [k.replace("_", " ").title() for k in required if not form_data[k]]
    if missing:
        return jsonify({"success": False, "error": f"Missing: {', '.join(missing)}"}), 400

    if not is_valid_email(form_data["email"]):
        return jsonify({"success": False, "error": "Please enter a valid email address"}), 400

    if not is_valid_phone(form_data["viber_number"]):
        return jsonify({"success": False, "error": "Please enter a valid Viber/phone number"}), 400

    if form_data["request_type_name"] == "Feature Proposal" and not form_data["title"]:
        return jsonify({"success": False, "error": "Missing: Short Description of the Feature"}), 400

    if form_data["anydesk_id"] and not re.match(r'^\d{9}$', form_data["anydesk_id"]):
        return jsonify({"success": False, "error": "AnyDesk ID must be exactly 9 digits"}), 400

    raw_files = []
    for f in request.files.getlist("attachments")[:5]:
        if f and f.filename:
            data = f.read()
            err = validate_attachment(f.filename, data)
            if err:
                return jsonify({"success": False, "error": err}), 400
            raw_files.append({
                "filename":     f.filename,
                "content_type": f.content_type or "application/octet-stream",
                "data":         data,
            })

    site_name = form_data["request_subcategory"] or form_data["request_category"]

    issue_row = {
        "site_name":           site_name,
        "employee_name":       form_data["employee_name"],
        "company_name":        form_data["company_name"],
        "viber_number":        form_data["viber_number"],
        "email":               form_data["email"],
        "department":          form_data["department"],
        "description":         form_data["description"],
        "from_helpdesk":       True,
        "ticket_type":         form_data["ticket_type"],
        "request_category":    form_data["request_category"],
        "request_subcategory": form_data["request_subcategory"],
        "request_type_name":   form_data["request_type_name"],
        "business_impact":     form_data["business_impact"],
        "urgency":             form_data["urgency"],
        "priority":            form_data["priority"],
    }
    if form_data["anydesk_id"]:
        issue_row["anydesk_id"] = form_data["anydesk_id"]
    if form_data["title"]:
        issue_row["title"] = form_data["title"]
    if form_data["request_to_department_id"]:
        issue_row["request_to_department_id"] = form_data["request_to_department_id"]

    ticket_number = None
    issue_id = None
    attachment_urls: list[str] = []
    created_issue: dict | None = None
    matched_fix: dict | None = None

    if SUPABASE_URL and SUPABASE_SERVICE_KEY:
        try:
            rows = supabase_req("POST", "/issues", data=issue_row,
                                extra_headers={"Prefer": "return=representation"})
            if rows:
                created_issue = dict(rows[0])
                ticket_number = created_issue.get("ticket_number")
                issue_id      = created_issue.get("id")
        except Exception as exc:
            current_app.logger.error("Helpdesk issue save failed: %s", exc)

        if issue_id and raw_files:
            for i, f in enumerate(raw_files):
                url = _upload_issue_attachment(issue_id, i, f["filename"], f["data"], f["content_type"])
                if url:
                    attachment_urls.append(url)
            if attachment_urls:
                try:
                    supabase_req("PATCH", "/issues",
                                 data={"attachment_urls": attachment_urls},
                                 params={"id": f"eq.{issue_id}"})
                except Exception as exc:
                    current_app.logger.error("Helpdesk attachment URL save failed: %s", exc)

        if issue_id and created_issue:
            matched_fix = apply_common_fix_match(
                issue_id, created_issue.get("title") or "", created_issue.get("description") or "")
            if matched_fix:
                for field in ("business_impact", "urgency", "priority"):
                    if field in matched_fix:
                        created_issue[field] = matched_fix[field]

    email_attachments = [{"filename": f["filename"], "data": f["data"]} for f in raw_files]
    try:
        send_helpdesk_email(form_data, ticket_number, attachments=email_attachments, issue_id=issue_id)
    except Exception as exc:
        current_app.logger.error("send_helpdesk_email failed: %s", exc)

    try:
        send_helpdesk_confirmation_email(form_data, ticket_number, issue_id=issue_id)
    except Exception as exc:
        current_app.logger.error("send_helpdesk_confirmation_email failed: %s", exc)

    if created_issue:
        from services.it_bot import notify_ticket_created
        if attachment_urls:
            created_issue["attachment_urls"] = attachment_urls
        created_issue = apply_auto_assignment(created_issue)
        notify_ticket_created(created_issue)
        _check_outage(created_issue)

    msg = (f"Your ticket {ticket_number} has been submitted. The IT team will be in touch shortly."
           if ticket_number else
           "Your ticket has been submitted. The IT team will be in touch shortly.")
    matched_fix_info = (
        {"fix_name": matched_fix["fix_name"], "match_count": matched_fix["match_count"]}
        if matched_fix else None
    )
    return jsonify({"success": True, "message": msg, "ticket_number": ticket_number, "matched_fix": matched_fix_info})


@issues_bp.post("/api/helpdesk")
def api_submit_helpdesk():
    return _submit_helpdesk_issue()


@issues_bp.post("/report")
def report():
    """Legacy endpoint — kept for backwards compat."""
    return _submit_issue()


@issues_bp.post("/api/issues")
def api_submit_issue():
    return _submit_issue()


@issues_bp.get("/admin/issues/<issue_id>")
def admin_issue_detail(issue_id):
    return render_template("issue_view.html", issue_id=issue_id)


@issues_bp.get("/api/admin/issues")
def admin_get_issues():
    _, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/issues", params={
            "select": "*",
            "order":  "created_at.desc",
        }) or []
        shift_map = fetch_shift_map()
        for r in rows:
            end_at = r.get("resolved_at") if r.get("status") in ("resolved", "closed") else None
            r["shift_age_days"] = shift_age_days(r.get("created_at"), end_at, shift_map.get(r.get("assigned_to")))
        return jsonify(rows)
    except Exception as exc:
        current_app.logger.error("admin_get_issues failed: %s", exc)
        return jsonify({"error": "Failed to fetch issues"}), 500


@issues_bp.get("/issues")
def issues_page():
    return render_template("issues_page.html")


@issues_bp.get("/api/issues/scoped")
def issues_get_scoped():
    """Current issues list: admins/management see everything, department heads
    see only issues routed to their own department."""
    from controllers.user_page import _dept_id_for

    username, user_row, err = _require_dept_head()
    if err:
        return jsonify(err[0]), err[1]

    try:
        if user_row.get("is_admin") or user_row.get("is_management"):
            rows = supabase_req("GET", "/issues", params={
                "select": "*",
                "order":  "created_at.desc",
            }) or []
        else:
            dept_id = _dept_id_for(user_row.get("department"))
            if not dept_id:
                return jsonify([])
            rows = supabase_req("GET", "/issues", params={
                "request_to_department_id": f"eq.{dept_id}",
                "select": "*",
                "order":  "created_at.desc",
            }) or []
        shift_map = fetch_shift_map()
        for r in rows:
            end_at = r.get("resolved_at") if r.get("status") in ("resolved", "closed") else None
            r["shift_age_days"] = shift_age_days(r.get("created_at"), end_at, shift_map.get(r.get("assigned_to")))
        return jsonify(rows)
    except Exception as exc:
        current_app.logger.error("issues_get_scoped failed: %s", exc)
        return jsonify({"error": "Failed to fetch issues"}), 500


@issues_bp.route("/api/admin/issues/<issue_id>", methods=["PATCH"])
def admin_patch_issue(issue_id):
    admin_username, issue, err = _require_issue_access(issue_id)
    if err:
        return jsonify(err[0]), err[1]
    body    = request.get_json(silent=True) or {}
    allowed = {"status", "assigned_to", "title", "resolution_notes", "resolved_by", "request_to_department_id", "resolution_action_ids", "resolution_attachment_urls", "resolution_remarks", "reporter_teams_upn"}
    patch   = {k: v for k, v in body.items() if k in allowed}
    if not patch:
        return jsonify({"error": "Nothing to update"}), 400

    # Current issue already fetched by the guard — used to detect status transitions
    old_status      = issue.get("status")
    old_assigned_to = issue.get("assigned_to")

    new_status = patch.get("status")
    notify_resolved = (
        new_status in ("resolved", "closed")
        and old_status not in ("resolved", "closed")
        and issue is not None
    )

    new_assigned_to  = patch.get("assigned_to")
    notify_assigned  = (
        "assigned_to" in patch
        and new_assigned_to
        and new_assigned_to != old_assigned_to
        and issue is not None
    )

    if notify_resolved:
        from datetime import datetime, timezone
        patch["resolved_at"] = datetime.now(timezone.utc).isoformat()

    try:
        supabase_req("PATCH", "/issues", data=patch, params={"id": f"eq.{issue_id}"})
    except Exception as exc:
        current_app.logger.error("admin_patch_issue failed: %s", exc)
        return jsonify({"error": "Update failed"}), 500

    if issue:
        from services.it_bot import notify_ticket_updated, build_changes
        changes = build_changes(issue, patch)
        if changes:
            notify_ticket_updated({**issue, **patch}, changes)

    if notify_resolved:
        resolution_notes = (patch.get("resolution_notes") or "").strip()
        resolver_name    = (patch.get("resolved_by") or "").strip()
        action_names     = resolve_action_names(patch.get("resolution_action_ids") or [])
        attachment_urls  = [u for u in (patch.get("resolution_attachment_urls") or []) if u]
        try:
            send_issue_resolved_email(
                issue, resolution_notes, resolver_name, new_status,
                action_names=action_names, attachment_urls=attachment_urls,
            )
        except Exception as exc:
            current_app.logger.error("send_issue_resolved_email failed: %s", exc)

        # Auto-comment for issues not linked to any dev item, task, or user task
        has_linked = any([
            issue.get("dev_item_id"),
            issue.get("task_id"),
            issue.get("user_task_id"),
        ])
        if not has_linked:
            resolver_display = resolver_name or admin_username
            plain_notes      = _strip_html(resolution_notes)
            comment_parts    = [f"Marked as resolved by {resolver_display}."]
            if plain_notes:
                comment_parts.append(f"\nResolution Notes:\n{plain_notes}")
            try:
                supabase_req("POST", "/issue_comments", data={
                    "issue_id": issue_id,
                    "username": admin_username,
                    "comment":  "\n".join(comment_parts),
                }, extra_headers={"Prefer": "return=representation"})
            except Exception as exc:
                current_app.logger.warning("auto-resolve comment failed: %s", exc)

    if notify_assigned:
        try:
            dev_users = supabase_req("GET", "/users", params={
                "username": f"in.({new_assigned_to},{admin_username})",
                "select":   "username,first_name,last_name,email",
            })
            dev_user   = next((u for u in (dev_users or []) if u["username"] == new_assigned_to), None)
            admin_user = next((u for u in (dev_users or []) if u["username"] == admin_username), None)
            assigned_by = (
                f"{admin_user.get('first_name','')} {admin_user.get('last_name','')}".strip()
                or admin_username
            ) if admin_user else admin_username
            if dev_user:
                action_token = _issue_email_action_token(issue_id)
                send_issue_assigned_email(issue, dev_user, assigned_by, action_token=action_token)
        except Exception as exc:
            current_app.logger.error("send_issue_assigned_email failed: %s", exc)

        try:
            from services.mentions import issue_url
            from services.it_bot import notify_assignment
            admin_rows = supabase_req("GET", "/users", params={
                "username": f"eq.{admin_username}",
                "select":   "first_name,last_name",
            })
            assigner_display = (
                f"{admin_rows[0].get('first_name','')} {admin_rows[0].get('last_name','')}".strip()
                or admin_username
            ) if admin_rows else admin_username
            label = issue.get("ticket_number") or issue_id
            notify_assignment(
                assigned_username=new_assigned_to,
                assigned_by=admin_username,
                entity_type="issue",
                entity_id=issue_id,
                entity_label=label,
                title=issue.get("title") or issue.get("description", "")[:80],
                url=issue_url(issue_id),
                assigned_by_display_name=assigner_display,
            )
        except Exception as exc:
            current_app.logger.warning("notify_assignment (issue) failed: %s", exc)

    # Cascade assigned_to change to the linked user_task
    if "assigned_to" in patch and issue and issue.get("user_task_id"):
        try:
            supabase_req("PATCH", "/user_tasks",
                         data={"assigned_to": patch.get("assigned_to")},
                         params={"id": f"eq.{issue['user_task_id']}"})
        except Exception as exc:
            current_app.logger.warning("admin_patch_issue: user_task assigned_to sync failed: %s", exc)

    # Cascade resolution to all directly linked issues
    if notify_resolved and issue is not None:
        try:
            _cascade_linked_resolution(
                issue_id=issue_id,
                issue=issue,
                patch=patch,
                admin_username=admin_username,
                new_status=new_status,
            )
        except Exception as exc:
            current_app.logger.warning("cascade_linked_resolution failed: %s", exc)

    return jsonify({"success": True})


@issues_bp.post("/api/admin/issues/<issue_id>/promote")
def admin_promote_issue(issue_id):
    admin_username, issue, err = _require_issue_access(issue_id)
    if err:
        return jsonify(err[0]), err[1]

    if issue.get("dev_item_id"):
        return jsonify({"error": "Already promoted to a dev item"}), 409

    body     = request.get_json(silent=True) or {}
    assignee          = (body.get("assigned_to")  or "").strip() or None
    custom_title      = (body.get("title")        or "").strip() or None
    custom_desc       = (body.get("description")  or "").strip() or None
    custom_system_ids = [str(sid) for sid in (body.get("system_ids") or []) if sid]

    title = custom_title or (issue.get("title") or
             f"[{issue['site_name']}] {issue['description'][:80]}{'…' if len(issue['description']) > 80 else ''}")
    desc  = custom_desc or (
        f"Reported by {issue['employee_name']} ({issue['company_name']}, {issue['department']})\n"
        f"Email: {issue['email']}\n\n"
        f"{issue['description']}"
    )

    # Resolve system IDs — use custom selection if provided, else fall back to site_name lookup
    sys_id  = None
    sys_ids = custom_system_ids if custom_system_ids else []
    if not sys_ids:
        site_nm = (issue.get("site_name") or "").strip()
        if site_nm:
            try:
                sys_rows = supabase_req("GET", "/systems", params={"name": f"eq.{site_nm}", "select": "id"})
                if sys_rows:
                    sys_id  = sys_rows[0]["id"]
                    sys_ids = [sys_id]
            except Exception as exc:
                current_app.logger.warning("promote: system lookup failed: %s", exc)
    else:
        sys_id = sys_ids[0] if sys_ids else None

    dev_item_data = {
        "title":       title,
        "description": desc,
        "status":      "pending",
        "created_by":  admin_username,
    }
    if sys_id:
        dev_item_data["system_id"] = sys_id
    if sys_ids:
        dev_item_data["system_ids"] = sys_ids
    if assignee:
        dev_item_data["assigned_to"] = assignee
    try:
        new_item = supabase_req("POST", "/dev_items", data=dev_item_data,
                                extra_headers={"Prefer": "return=representation"})
    except Exception as exc:
        current_app.logger.error("promote create dev_item failed: %s", exc)
        return jsonify({"error": "Failed to create dev item"}), 500

    dev_item_id = new_item[0]["id"] if new_item else None
    new_dev_item = new_item[0] if new_item else {}
    if dev_item_id:
        from controllers.user_page import _dept_id_for

        # Fetch admin + assignee details (department included so the issue's
        # routing can be kept in sync with whoever it's now assigned to)
        try:
            usernames = list(filter(None, [admin_username, assignee]))
            user_rows = supabase_req("GET", "/users", params={
                "username": f"in.({','.join(usernames)})",
                "select":   "username,first_name,last_name,display_name,email,department",
            }) if usernames else []
            admin_info    = next((u for u in (user_rows or []) if u["username"] == admin_username), {})
            assignee_info = next((u for u in (user_rows or []) if u["username"] == assignee), {}) if assignee else {}
            promoted_by   = (
                admin_info.get("display_name") or
                f"{admin_info.get('first_name','')} {admin_info.get('last_name','')}".strip() or
                admin_username
            )
            assignee_name = (
                f"{assignee_info.get('first_name','')} {assignee_info.get('last_name','')}".strip() or
                assignee or ""
            )
        except Exception as exc:
            current_app.logger.warning("promote: user lookup failed: %s", exc)
            promoted_by, assignee_name, assignee_info = admin_username, assignee or "", {}

        issue_patch = {"dev_item_id": dev_item_id}
        if assignee:
            issue_patch["status"]      = "in_progress"
            issue_patch["assigned_to"] = assignee  # always update assigned_to
            dept_id = _dept_id_for(assignee_info.get("department"))
            if dept_id:
                issue_patch["request_to_department_id"] = dept_id
        try:
            supabase_req("PATCH", "/issues", data=issue_patch, params={"id": f"eq.{issue_id}"})
        except Exception as exc:
            current_app.logger.error("promote link issue failed: %s", exc)

        # Email to IT team
        try:
            send_issue_promoted_to_dev_email(issue, new_dev_item, assignee_name, promoted_by)
        except Exception as exc:
            current_app.logger.warning("promote dev email failed: %s", exc)

        # Assignment email to the assigned developer
        if assignee and assignee_info:
            try:
                action_token = _issue_email_action_token(issue_id)
                send_issue_assigned_email(issue, assignee_info, promoted_by, action_token=action_token)
            except Exception as exc:
                current_app.logger.warning("promote dev assigned email failed: %s", exc)

        # Bot notification
        try:
            from services.it_bot import notify_issue_promoted_to_dev
            updated_issue = {**issue, **issue_patch}
            notify_issue_promoted_to_dev(updated_issue, new_dev_item)
        except Exception as exc:
            current_app.logger.warning("promote dev bot notify failed: %s", exc)

    return jsonify({"success": True, "dev_item_id": dev_item_id})


@issues_bp.post("/api/admin/issues/<issue_id>/promote-task")
def admin_promote_issue_to_task(issue_id):
    admin_username, issue, err = _require_issue_access(issue_id)
    if err:
        return jsonify(err[0]), err[1]

    if issue.get("task_id"):
        return jsonify({"error": "Already promoted to a task"}), 409

    body     = request.get_json(silent=True) or {}
    assignee = (body.get("assigned_to") or "").strip() or None

    _plain_desc = _strip_html(issue.get('description') or '')
    task_name = (issue.get("title") or
                 f"[{issue['site_name']}] {_plain_desc[:80]}{'…' if len(_plain_desc) > 80 else ''}")
    desc = (
        f"Reported by {issue['employee_name']} ({issue['company_name']}, {issue.get('department','')})\n"
        f"Email: {issue['email']}\n\n"
        f"{_plain_desc}"
    )
    task_data = {
        "task_name":   task_name,
        "description": desc,
        "issue_id":    issue_id,
        "status":      "open",
        "is_active":   True,
        "created_by":  admin_username,
    }
    if assignee:
        task_data["assigned_to"] = assignee
    try:
        new_task = supabase_req("POST", "/tasks", data=task_data,
                                extra_headers={"Prefer": "return=representation"})
    except Exception as exc:
        current_app.logger.error("promote-task create task failed: %s", exc)
        return jsonify({"error": "Failed to create task"}), 500

    task_id  = new_task[0]["id"] if new_task else None
    new_task_obj = new_task[0] if new_task else {}
    if task_id:
        from controllers.user_page import _dept_id_for

        # Fetch admin + assignee details (department included so the issue's
        # routing can be kept in sync with whoever it's now assigned to)
        try:
            usernames = list(filter(None, [admin_username, assignee]))
            user_rows = supabase_req("GET", "/users", params={
                "username": f"in.({','.join(usernames)})",
                "select":   "username,first_name,last_name,display_name,email,department",
            }) if usernames else []
            admin_info    = next((u for u in (user_rows or []) if u["username"] == admin_username), {})
            assignee_info = next((u for u in (user_rows or []) if u["username"] == assignee), {}) if assignee else {}
            promoted_by   = (
                admin_info.get("display_name") or
                f"{admin_info.get('first_name','')} {admin_info.get('last_name','')}".strip() or
                admin_username
            )
            assignee_name = (
                f"{assignee_info.get('first_name','')} {assignee_info.get('last_name','')}".strip() or
                assignee or ""
            )
        except Exception as exc:
            current_app.logger.warning("promote-task: user lookup failed: %s", exc)
            promoted_by, assignee_name, assignee_info = admin_username, assignee or "", {}

        issue_patch = {"task_id": task_id}
        if assignee:
            issue_patch["status"]      = "in_progress"
            issue_patch["assigned_to"] = assignee  # always update assigned_to
            dept_id = _dept_id_for(assignee_info.get("department"))
            if dept_id:
                issue_patch["request_to_department_id"] = dept_id
        try:
            supabase_req("PATCH", "/issues", data=issue_patch, params={"id": f"eq.{issue_id}"})
        except Exception as exc:
            current_app.logger.error("promote-task link issue failed: %s", exc)

        # Email to IT team
        try:
            send_issue_promoted_to_task_email(issue, new_task_obj, assignee_name, promoted_by)
        except Exception as exc:
            current_app.logger.warning("promote-task email failed: %s", exc)

        # Assignment email to the assigned developer
        if assignee and assignee_info:
            try:
                action_token = _issue_email_action_token(issue_id)
                send_issue_assigned_email(issue, assignee_info, promoted_by, action_token=action_token)
            except Exception as exc:
                current_app.logger.warning("promote-task assigned email failed: %s", exc)

        # Bot notification
        try:
            from services.it_bot import notify_issue_promoted_to_task
            updated_issue = {**issue, **issue_patch}
            notify_issue_promoted_to_task(updated_issue, new_task_obj)
        except Exception as exc:
            current_app.logger.warning("promote-task bot notify failed: %s", exc)

    return jsonify({"success": True, "task_id": task_id})


@issues_bp.post("/api/admin/issues/<issue_id>/promote-epic")
def admin_promote_issue_to_epic(issue_id):
    admin_username, issue, err = _require_issue_access(issue_id)
    if err:
        return jsonify(err[0]), err[1]

    if issue.get("epic_id"):
        return jsonify({"error": "Already promoted to an epic"}), 409

    _plain_desc = _strip_html(issue.get('description') or '')
    body = request.get_json(silent=True) or {}
    epic_name = (body.get("epic_name") or "").strip() or (
        issue.get("title") or
        f"[{issue['site_name']}] {_plain_desc[:80]}{'…' if len(_plain_desc) > 80 else ''}"
    )
    epic_desc = (
        f"Reported by {issue['employee_name']} ({issue['company_name']}, {issue.get('department', '')})\n"
        f"Email: {issue['email']}\n\n"
        f"{_plain_desc}"
    )

    from controllers.user_page import _dept_id_for

    # Epics have no assignee of their own, so the issue stays with
    # whoever it's already assigned to, or defaults to the promoting
    # admin if it was still unassigned.
    sync_username = issue.get("assigned_to") or admin_username

    # Fetch admin + sync-target details (department + email included so the
    # issue's routing and the epic's assignee fields can be kept in sync
    # with whoever owns it now)
    try:
        usernames  = list(filter(None, [admin_username, sync_username]))
        user_rows  = supabase_req("GET", "/users", params={
            "username": f"in.({','.join(usernames)})",
            "select":   "username,first_name,last_name,display_name,department,email",
        }) if usernames else []
        admin_info = next((u for u in (user_rows or []) if u["username"] == admin_username), {})
        sync_info  = next((u for u in (user_rows or []) if u["username"] == sync_username), {})
        promoted_by = (
            admin_info.get("display_name") or
            f"{admin_info.get('first_name','')} {admin_info.get('last_name','')}".strip() or
            admin_username
        )
    except Exception as exc:
        current_app.logger.warning("promote-epic: user lookup failed: %s", exc)
        promoted_by, sync_info = admin_username, {}

    assignee_name = (
        sync_info.get("display_name") or
        f"{sync_info.get('first_name','')} {sync_info.get('last_name','')}".strip() or
        sync_username
    )

    # Reporter comes straight off the issue, not the users table — the
    # person who filed it may never have had a gateway account.
    epic_data = {
        "epic_name":        epic_name,
        "epic_description": epic_desc,
        "epic_status":      "for_approval",
        "is_active":        True,
        "assignee_name":    assignee_name,
        "assignee_email":   sync_info.get("email") or None,
        "reporter_name":    issue.get("employee_name") or None,
        "reporter_email":   issue.get("email") or None,
    }
    try:
        new_epic = supabase_req("POST", "/epics", data=epic_data,
                                extra_headers={"Prefer": "return=representation"})
    except Exception as exc:
        current_app.logger.error("promote-epic create epic failed: %s", exc)
        return jsonify({"error": "Failed to create epic"}), 500

    epic_id = new_epic[0]["epic_id"] if new_epic else None
    if epic_id:
        issue_patch = {"epic_id": epic_id, "status": "in_progress"}
        if not issue.get("assigned_to"):
            issue_patch["assigned_to"] = sync_username
        dept_id = _dept_id_for(sync_info.get("department"))
        if dept_id:
            issue_patch["request_to_department_id"] = dept_id

        try:
            supabase_req("PATCH", "/issues", data=issue_patch, params={"id": f"eq.{issue_id}"})
        except Exception as exc:
            current_app.logger.error("promote-epic link issue failed: %s", exc)

        # Activity comment on the issue (fire-and-forget)
        try:
            supabase_req("POST", "/issue_comments", data={
                "issue_id": issue_id,
                "username": admin_username,
                "comment":  f'Promoted to Developer Board Epic "{epic_name}" by {promoted_by}.',
            }, extra_headers={"Prefer": "return=representation"})
        except Exception as exc:
            current_app.logger.warning("promote-epic issue comment failed: %s", exc)

        # Activity comment on the new epic (fire-and-forget)
        ticket_ref = issue.get("ticket_number") or issue_id[:8]
        issue_title = issue.get("title") or _plain_desc[:80] or "Untitled"
        try:
            supabase_req("POST", "/epic_comments", data={
                "epic_id":  str(epic_id),
                "username": admin_username,
                "comment":  (
                    f"Epic created from issue #{ticket_ref} — {issue_title}, "
                    f"promoted by {promoted_by}.\n\n"
                    f"Dev items should be created to resolve this issue."
                ),
            }, extra_headers={"Prefer": "return=representation"})
        except Exception as exc:
            current_app.logger.warning("promote-epic epic comment failed: %s", exc)

        # Email notification (fire-and-forget)
        try:
            send_issue_promoted_to_epic_email(issue, new_epic[0], promoted_by)
        except Exception as exc:
            current_app.logger.warning("promote-epic email failed: %s", exc)

        # Bot notification (fire-and-forget)
        try:
            from services.it_bot import notify_issue_promoted_to_epic, notify_epic_approval_requested
            updated_issue = {**issue, **issue_patch}
            notify_issue_promoted_to_epic(updated_issue, new_epic[0])
            notify_epic_approval_requested(new_epic[0])
        except Exception as exc:
            current_app.logger.warning("promote-epic bot notify failed: %s", exc)

    return jsonify({"success": True, "epic_id": epic_id})


@issues_bp.post("/api/admin/issues/<issue_id>/promote-discussion")
def admin_promote_issue_to_discussion(issue_id):
    admin_username, issue, err = _require_issue_access(issue_id)
    if err:
        return jsonify(err[0]), err[1]

    if issue.get("discussion_id"):
        return jsonify({"error": "Already promoted to a discussion"}), 409

    _plain_desc = _strip_html(issue.get('description') or '')
    body = request.get_json(silent=True) or {}
    title = (body.get("title") or "").strip() or (
        issue.get("title") or
        f"[{issue['site_name']}] {_plain_desc[:80]}{'…' if len(_plain_desc) > 80 else ''}"
    )
    description = (
        f"Reported by {issue['employee_name']} ({issue['company_name']}, {issue.get('department', '')})\n"
        f"Email: {issue['email']}\n\n"
        f"{_plain_desc}"
    )
    raw_participants = body.get("participants") or []
    participants = list(dict.fromkeys(p for p in raw_participants if p)) if isinstance(raw_participants, list) else []
    if issue.get("assigned_to") and issue["assigned_to"] not in participants:
        participants.append(issue["assigned_to"])

    from services.discussions import add_discussion_comment
    try:
        new_discussion = supabase_req("POST", "/discussions", data={
            "title":       title,
            "description": description,
            "status":      "pending",
            "participants": participants,
            "created_by":  admin_username,
        })
    except Exception as exc:
        current_app.logger.error("promote-discussion create discussion failed: %s", exc)
        return jsonify({"error": "Failed to create discussion"}), 500

    discussion = new_discussion[0] if new_discussion else {}
    discussion_id = discussion.get("id")
    if discussion_id:
        try:
            supabase_req("PATCH", "/issues", data={"discussion_id": discussion_id}, params={"id": f"eq.{issue_id}"})
        except Exception as exc:
            current_app.logger.error("promote-discussion link issue failed: %s", exc)

        ticket_ref = issue.get("ticket_number") or issue_id[:8]
        try:
            supabase_req("POST", "/issue_comments", data={
                "issue_id": issue_id,
                "username": admin_username,
                "comment":  f'Promoted to Discussion "{title}" by {admin_username}.',
            })
        except Exception as exc:
            current_app.logger.warning("promote-discussion issue comment failed: %s", exc)

        try:
            add_discussion_comment(discussion_id, admin_username,
                                    f'Discussion created from issue #{ticket_ref}, promoted by {admin_username}.')
        except Exception as exc:
            current_app.logger.warning("promote-discussion discussion comment failed: %s", exc)

    return jsonify({"success": True, "discussion_id": discussion_id})


@issues_bp.get("/api/issues/<issue_id>/activity")
def get_issue_activity(issue_id):
    result = []

    try:
        rows = supabase_req("GET", "/issues", params={
            "id":     f"eq.{issue_id}",
            "select": "id,user_task_id,dev_item_id",
        })
    except Exception:
        return jsonify([])
    if not rows:
        return jsonify([])
    issue = rows[0]

    try:
        comments = supabase_req("GET", "/issue_comments", params={
            "issue_id": f"eq.{issue_id}",
            "order":    "created_at.asc",
            "select":   "id,username,comment,created_at,attachment_urls",
        })
        for c in (comments or []):
            result.append({
                "type":            "comment",
                "username":        c["username"],
                "text":            c["comment"],
                "created_at":      c["created_at"],
                "attachment_urls": c.get("attachment_urls"),
            })
    except Exception:
        pass

    user_task_id = issue.get("user_task_id")
    if user_task_id:
        try:
            logs = supabase_req("GET", "/task_item_logs", params={
                "task_id": f"eq.{user_task_id}",
                "order":   "created_at.asc",
                "select":  "username,from_status,to_status,created_at",
            })
            for l in (logs or []):
                result.append({
                    "type":       "moved",
                    "source":     "task",
                    "username":   l["username"],
                    "from":       l.get("from_status"),
                    "to":         l["to_status"],
                    "created_at": l["created_at"],
                })
        except Exception:
            pass
        try:
            activity = supabase_req("GET", "/task_activity_logs", params={
                "task_id": f"eq.{user_task_id}",
                "order":   "created_at.asc",
                "select":  "username,message,created_at",
            })
            for a in (activity or []):
                result.append({
                    "type":       "note",
                    "source":     "task",
                    "username":   a["username"],
                    "text":       a["message"],
                    "created_at": a["created_at"],
                })
        except Exception:
            pass

    dev_item_id = issue.get("dev_item_id")
    if dev_item_id:
        try:
            logs = supabase_req("GET", "/dev_item_logs", params={
                "item_id": f"eq.{dev_item_id}",
                "order":   "created_at.asc",
                "select":  "username,from_status,to_status,created_at",
            })
            for l in (logs or []):
                result.append({
                    "type":       "moved",
                    "source":     "dev",
                    "username":   l["username"],
                    "from":       l.get("from_status"),
                    "to":         l["to_status"],
                    "created_at": l["created_at"],
                })
        except Exception:
            pass

    usernames = {r["username"] for r in result if r.get("username")}
    user_info = {}
    if usernames:
        try:
            urows = supabase_req("GET", "/users", params={
                "username": f"in.({','.join(usernames)})",
                "select":   "username,first_name,last_name,display_name,avatar_url",
            })
            for u in (urows or []):
                display = u.get("display_name") or f"{u.get('first_name','')} {u.get('last_name','')}".strip() or u["username"]
                user_info[u["username"]] = {"display_name": display, "avatar_url": u.get("avatar_url") or ""}
        except Exception:
            pass
    for r in result:
        info = user_info.get(r.get("username"), {})
        r["display_name"] = info.get("display_name") or r.get("username")
        r["avatar_url"]   = info.get("avatar_url") or ""

    result.sort(key=lambda x: x.get("created_at") or "")
    return jsonify(result)


@issues_bp.post("/api/issues/<issue_id>/comments")
def post_issue_comment(issue_id):
    username = request.headers.get("X-Gateway-Username", "").strip().lower()
    if not username:
        return jsonify({"error": "Authentication required"}), 401

    body    = request.get_json(silent=True) or {}
    comment = (body.get("comment") or "").strip()
    if not comment:
        return jsonify({"error": "Comment cannot be empty"}), 400
    attachment_urls = [u for u in (body.get("attachment_urls") or []) if u][:5]

    row = {
        "issue_id": issue_id,
        "username": username,
        "comment":  comment,
    }
    if attachment_urls:
        row["attachment_urls"] = attachment_urls
    try:
        rows = supabase_req("POST", "/issue_comments", data=row,
                             extra_headers={"Prefer": "return=representation"})
        saved = rows[0] if rows else {}

        # Notify the reporter by email — best-effort, never blocks the response
        try:
            issue_rows = supabase_req("GET", "/issues", params={
                "id":     f"eq.{issue_id}",
                "select": "id,email,employee_name,site_name,ticket_number,title,description,assigned_to",
            })
            if issue_rows:
                send_issue_comment_email(issue_rows[0], comment, username)
        except Exception as email_exc:
            current_app.logger.warning("Comment email notification failed: %s", email_exc)

        # Notify the assignee by email — best-effort, never blocks the response
        try:
            assigned_to = issue_rows[0].get("assigned_to") if issue_rows else None
            if assigned_to and assigned_to != username:
                assignee_rows = supabase_req("GET", "/users", params={
                    "username": f"eq.{assigned_to}",
                    "select":   "username,display_name,first_name,last_name,email",
                })
                if assignee_rows and assignee_rows[0].get("email"):
                    a = assignee_rows[0]
                    assignee_name = a.get("display_name") or f"{a.get('first_name','')} {a.get('last_name','')}".strip() or a["username"]
                    from services.email import send_comment_notification_email
                    from services.mentions import issue_url
                    title = issue_rows[0].get("title") or issue_rows[0].get("ticket_number") or "Issue"
                    send_comment_notification_email(
                        a["email"], assignee_name, "that's assigned to you", "issue",
                        title, comment, username, issue_url(issue_id),
                    )
        except Exception as email_exc:
            current_app.logger.warning("Comment assignee email notification failed: %s", email_exc)

        # Notify @mentioned users via Teams DM + email — best-effort, never blocks the response
        try:
            from services.mentions import notify_comment_mentions, issue_url
            label = (issue_rows[0].get("ticket_number") if issue_rows else None) or issue_id
            notify_comment_mentions(comment, username, "issue", issue_id, label, issue_url(issue_id))
        except Exception as mention_exc:
            current_app.logger.warning("Comment mention notification failed: %s", mention_exc)

        return jsonify({"success": True, "comment": saved})
    except Exception as exc:
        current_app.logger.error("post_issue_comment failed: %s", exc)
        return jsonify({"error": "Failed to save comment"}), 500


@issues_bp.post("/api/issues/<issue_id>/view")
def record_issue_view(issue_id):
    """Upserts a viewed_at timestamp for the calling staff member — powers
    the admin-only "seen by" list on the issue modal."""
    username = request.headers.get("X-Gateway-Username", "").strip().lower()
    if not username:
        return jsonify({"error": "Authentication required"}), 401
    try:
        from datetime import datetime, timezone
        supabase_req("POST", "/issue_views", data={
            "issue_id":  issue_id,
            "username":  username,
            "viewed_at": datetime.now(timezone.utc).isoformat(),
        }, params={"on_conflict": "issue_id,username"},
           extra_headers={"Prefer": "resolution=merge-duplicates,return=minimal"})
    except Exception as exc:
        current_app.logger.warning("record_issue_view failed for %s/%s: %s", issue_id, username, exc)
    return jsonify({"ok": True})


@issues_bp.get("/api/admin/issues/<issue_id>/viewers")
def get_issue_viewers(issue_id):
    """Admin-only: who has opened this issue, most recent first."""
    username = request.headers.get("X-Gateway-Username", "").strip().lower()
    if not username:
        return jsonify({"error": "Authentication required"}), 401
    try:
        rows = supabase_req("GET", "/users", params={"username": f"eq.{username}", "select": "is_admin"})
    except Exception as exc:
        current_app.logger.error("get_issue_viewers: user lookup failed: %s", exc)
        return jsonify({"error": "Authentication failed"}), 500
    if not rows or not rows[0].get("is_admin"):
        return jsonify({"error": "Admin access required"}), 403

    try:
        views = supabase_req("GET", "/issue_views", params={
            "issue_id": f"eq.{issue_id}",
            "order":    "viewed_at.desc",
            "select":   "username,viewed_at",
        }) or []
    except Exception as exc:
        current_app.logger.error("get_issue_viewers failed: %s", exc)
        return jsonify({"error": "Failed to fetch viewers"}), 500

    usernames = [v["username"] for v in views]
    user_info = {}
    if usernames:
        try:
            urows = supabase_req("GET", "/users", params={
                "username": f"in.({','.join(usernames)})",
                "select":   "username,first_name,last_name,display_name,avatar_url",
            })
            for u in (urows or []):
                display = u.get("display_name") or f"{u.get('first_name','')} {u.get('last_name','')}".strip() or u["username"]
                user_info[u["username"]] = {"display_name": display, "avatar_url": u.get("avatar_url") or ""}
        except Exception:
            pass
    for v in views:
        info = user_info.get(v["username"], {})
        v["display_name"] = info.get("display_name") or v["username"]
        v["avatar_url"]   = info.get("avatar_url") or ""
    return jsonify(views)


@issues_bp.post("/api/admin/issues/<issue_id>/acknowledge")
def toggle_issue_acknowledge(issue_id):
    """Management / department heads / admins mark an issue as presented to
    them. Dept heads only for issues routed to their own department (same
    access rule as every other issue action)."""
    username, issue, err = _require_issue_access(issue_id)
    if err:
        return jsonify(err[0]), err[1]

    body         = request.get_json(silent=True) or {}
    acknowledged = bool(body.get("acknowledged"))

    from datetime import datetime, timezone
    patch = {
        "acknowledged":    acknowledged,
        "acknowledged_by": username if acknowledged else None,
        "acknowledged_at": datetime.now(timezone.utc).isoformat() if acknowledged else None,
    }
    try:
        rows = supabase_req("PATCH", "/issues", data=patch, params={"id": f"eq.{issue_id}"},
                             extra_headers={"Prefer": "return=representation"})
    except Exception as exc:
        current_app.logger.error("toggle_issue_acknowledge failed for %s: %s", issue_id, exc)
        return jsonify({"error": "Failed to update acknowledgement"}), 500
    if not rows:
        return jsonify({"error": "Issue not found"}), 404

    try:
        supabase_req("POST", "/issue_comments", data={
            "issue_id": issue_id,
            "username": username,
            "comment":  "Acknowledged this issue." if acknowledged else "Removed acknowledgement from this issue.",
        })
    except Exception as exc:
        current_app.logger.warning("toggle_issue_acknowledge: history comment failed: %s", exc)

    return jsonify(rows[0])


@issues_bp.get("/api/admin/issues/search")
def admin_search_issues():
    _, _, err = _require_dept_head()
    if err:
        return jsonify(err[0]), err[1]
    q = request.args.get("q", "").strip()
    try:
        params = {
            "select": "id,ticket_number,title,description,status,site_name,employee_name",
            "order":  "created_at.desc",
            "limit":  "30",
        }
        if q:
            safe = q.replace("*", "").replace("(", "").replace(")", "")
            params["or"] = (
                f"(ticket_number.ilike.*{safe}*,"
                f"title.ilike.*{safe}*,"
                f"description.ilike.*{safe}*,"
                f"employee_name.ilike.*{safe}*,"
                f"site_name.ilike.*{safe}*)"
            )
        rows = supabase_req("GET", "/issues", params=params)
        return jsonify(rows or [])
    except Exception as exc:
        current_app.logger.error("admin_search_issues failed: %s", exc)
        return jsonify({"error": str(exc)}), 500


@issues_bp.post("/api/admin/issues/<issue_id>/link")
def admin_link_issue(issue_id):
    admin_username, issue, err = _require_issue_access(issue_id)
    if err:
        return jsonify(err[0]), err[1]

    body         = request.get_json(silent=True) or {}
    link_type    = body.get("link_type", "")       # 'issue' | 'task' | 'dev_item'
    target_id    = (body.get("target_id") or "").strip()
    is_duplicate = bool(body.get("is_duplicate"))

    if not link_type or not target_id:
        return jsonify({"error": "link_type and target_id are required"}), 400

    patch = {}

    if link_type == "issue":
        if target_id == issue_id:
            return jsonify({"error": "An issue cannot be linked to itself"}), 400
        # Verify target exists
        try:
            t_rows = supabase_req("GET", "/issues", params={
                "id":     f"eq.{target_id}",
                "select": "id,ticket_number,title,description,dev_item_id",
            })
        except Exception as exc:
            return jsonify({"error": "Failed to fetch target issue"}), 500
        if not t_rows:
            return jsonify({"error": "Target issue not found"}), 404
        target = t_rows[0]

        patch["linked_issue_id"] = target_id
        patch["is_duplicate"]    = is_duplicate

        # Append to multi-link array (preserving existing links)
        current_ids = list(issue.get("linked_issue_ids") or [])
        if target_id not in current_ids:
            current_ids.append(target_id)
        patch["linked_issue_ids"] = current_ids

        # If the target issue is already linked to a dev item, carry that link forward
        if target.get("dev_item_id"):
            patch["dev_item_id"] = target["dev_item_id"]

        if is_duplicate:
            from datetime import datetime, timezone
            ticket = target.get("ticket_number") or target_id[:8]
            label  = target.get("title") or (target.get("description") or "")[:80]
            patch["status"]           = "resolved"
            patch["resolution_notes"] = f"Duplicate of #{ticket}" + (f": {label}" if label else "")
            patch["resolved_by"]      = admin_username
            patch["resolved_at"]      = datetime.now(timezone.utc).isoformat()

    elif link_type == "task":
        # Verify task exists
        try:
            t_rows = supabase_req("GET", "/tasks", params={"id": f"eq.{target_id}", "select": "id"})
        except Exception:
            return jsonify({"error": "Failed to fetch target task"}), 500
        if not t_rows:
            return jsonify({"error": "Task not found"}), 404
        patch["task_id"] = target_id

    elif link_type == "dev_item":
        # Verify dev item exists
        try:
            t_rows = supabase_req("GET", "/dev_items", params={"id": f"eq.{target_id}", "select": "id,title"})
        except Exception:
            return jsonify({"error": "Failed to fetch target dev item"}), 500
        if not t_rows:
            return jsonify({"error": "Dev item not found"}), 404
        patch["dev_item_id"] = target_id
        if is_duplicate:
            dev_item_title = t_rows[0].get("title", "")
            patch["is_duplicate"] = True
            patch["status"]       = "in_progress"
            patch["resolution_notes"] = (
                f"Duplicate — tracked in dev board: {dev_item_title}"
                if dev_item_title else "Duplicate — tracked in dev board"
            )

    else:
        return jsonify({"error": f"Invalid link_type: {link_type}"}), 400

    try:
        supabase_req("PATCH", "/issues", data=patch, params={"id": f"eq.{issue_id}"})
    except Exception as exc:
        current_app.logger.error("admin_link_issue: patch failed: %s", exc)
        return jsonify({"error": "Failed to link issue"}), 500

    # Send resolved email if marked duplicate
    if is_duplicate and patch.get("status") == "resolved":
        try:
            send_issue_resolved_email(
                issue, patch.get("resolution_notes", ""), admin_username, "resolved",
            )
        except Exception as exc:
            current_app.logger.error("admin_link_issue: resolved email failed: %s", exc)

    return jsonify({"success": True})


@issues_bp.post("/api/admin/issues/<issue_id>/promote-user-task")
def admin_promote_issue_to_user_task(issue_id):
    admin_username, issue, err = _require_issue_access(issue_id)
    if err:
        return jsonify(err[0]), err[1]

    if issue.get("user_task_id"):
        return jsonify({"error": "Already promoted to a user task"}), 409

    body = request.get_json(silent=True) or {}

    _plain_desc = _strip_html(issue.get('description') or '')
    title = (issue.get("title") or
             f"[{issue['site_name']}] {_plain_desc[:80]}{'…' if len(_plain_desc) > 80 else ''}")
    desc = (
        f"Reported by {issue['employee_name']} ({issue['company_name']}, {issue.get('department', '')})\n"
        f"Email: {issue['email']}\n\n"
        f"{_plain_desc}"
    )

    # Use body-provided dept/assignee if given, otherwise fall back to issue values
    if "department_id" in body or "department_name" in body:
        dept_id   = body.get("department_id")
        dept_name = str(body.get("department_name") or "").strip() or None
    else:
        dept_id   = issue.get("request_to_department_id")
        dept_name = issue.get("department") or ""
        if dept_id and not dept_name:
            try:
                dept_rows = supabase_req("GET", "/departments", params={
                    "department_id": f"eq.{dept_id}", "select": "department_name",
                })
                if dept_rows:
                    dept_name = dept_rows[0].get("department_name", "")
            except Exception:
                pass

    assigned_to = str(body.get("assigned_to") or "").strip() or None

    try:
        new_task = supabase_req("POST", "/user_tasks", data={
            "title":           title,
            "description":     desc,
            "status":          "open",
            "created_by":      admin_username,
            "assigned_to":     assigned_to,
            "department_id":   dept_id,
            "department_name": dept_name or None,
        }, extra_headers={"Prefer": "return=representation"})
    except Exception as exc:
        current_app.logger.error("promote-user-task create user_task failed: %s", exc)
        return jsonify({"error": "Failed to create user task"}), 500

    user_task_id = new_task[0]["id"] if new_task else None
    if user_task_id:
        issue_patch = {"user_task_id": user_task_id, "status": "in_progress"}
        if assigned_to:
            issue_patch["assigned_to"] = assigned_to  # always update assigned_to
        if dept_id:
            issue_patch["request_to_department_id"] = dept_id
        try:
            supabase_req("PATCH", "/issues", data=issue_patch, params={"id": f"eq.{issue_id}"})
        except Exception as exc:
            current_app.logger.error("promote-user-task link issue failed: %s", exc)

    return jsonify({"success": True, "user_task_id": user_task_id})
