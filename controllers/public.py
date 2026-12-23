import re
import requests
from datetime import datetime, timedelta, timezone
from flask import Blueprint, render_template, jsonify, request, redirect, current_app

from config import HEALTH_CHECKS, EMAIL_CONFIG, IT_BOT_TEAMS_APP_ID
from services.sites import get_sites, system_icon_url, system_preview_urls
from services.supabase import supabase_req, resolve_action_names
from services.epics import build_epic_comment_feed
from services.common_fix_match import find_matching_common_fix
from services.email import (
    send_issue_resolved_email, send_issue_comment_email,
    send_issue_confirm_fix_email, send_issue_reopened_email,
)

public_bp = Blueprint("public", __name__)


@public_bp.get("/")
def index():
    all_sites     = get_sites()
    rgmc_sites    = [s for s in all_sites if s.get("category") == "RGMC"       and not s.get("is_windows_based") and not s.get("is_task")]
    sbic_sites    = [s for s in all_sites if s.get("category") == "SBIC"       and not s.get("is_windows_based") and not s.get("is_task")]
    nav_sites     = [s for s in all_sites if s.get("category") == "NAV Sites"  and not s.get("is_windows_based") and not s.get("is_task")]
    windows_sites = [s for s in all_sites if s.get("is_windows_based")         and not s.get("is_task")]
    task_sites    = [s for s in all_sites if s.get("is_task")]
    return render_template(
        "index.html",
        sites=all_sites,
        rgmc_sites=rgmc_sites,
        sbic_sites=sbic_sites,
        nav_sites=nav_sites,
        windows_sites=windows_sites,
        task_sites=task_sites,
        it_bot_teams_app_id=IT_BOT_TEAMS_APP_ID,
    )


@public_bp.get("/api/systems")
def get_systems():
    """Full systems list for the global search widget — same data index.html
    already embeds inline as ALL_SITES, exposed as JSON for every other page."""
    return jsonify(get_sites())


@public_bp.get("/report-issue")
def report_issue_page():
    return render_template("report_issue.html", it_bot_teams_app_id=IT_BOT_TEAMS_APP_ID)


@public_bp.get("/helpdesk")
def helpdesk_page():
    return render_template("helpdesk.html", it_bot_teams_app_id=IT_BOT_TEAMS_APP_ID)


@public_bp.get("/api/users/search")
def search_users():
    q = request.args.get("q", "").strip()
    if len(q) < 2:
        return jsonify([])
    safe = q.replace("*", "").replace("(", "").replace(")", "").replace(",", "")
    try:
        rows = supabase_req("GET", "/users", params={
            "select": "display_name,first_name,middle_initial,last_name,email,viber_number,company,department",
            "or":     f"(first_name.ilike.*{safe}*,last_name.ilike.*{safe}*,display_name.ilike.*{safe}*)",
            "limit":  "10",
        })
        return jsonify(rows or [])
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500


@public_bp.get("/api/users/mention-search")
def mention_search_users():
    requester = request.headers.get("X-Gateway-Username", "").strip().lower()
    if not requester:
        return jsonify({"error": "Authentication required"}), 401

    q = request.args.get("q", "").strip()
    safe = q.replace("*", "").replace("(", "").replace(")", "").replace(",", "")
    params = {
        "select": "username,display_name,first_name,last_name,avatar_url,department",
        "order":  "display_name.asc,first_name.asc",
        "limit":  "8",
    }
    if safe:
        params["or"] = f"(username.ilike.*{safe}*,first_name.ilike.*{safe}*,last_name.ilike.*{safe}*,display_name.ilike.*{safe}*)"
    try:
        rows = supabase_req("GET", "/users", params=params)
        return jsonify(rows or [])
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500


@public_bp.get("/api/helpdesk/categories")
def get_helpdesk_categories():
    rows = supabase_req("GET", "/request_category", params={
        "order":          "category_id.asc",
        "select":         "category_id,category_name,category_desc,category_group",
        "category_group": "eq.IT",
    })
    return jsonify(rows or [])


@public_bp.get("/api/helpdesk/subcategories")
def get_helpdesk_subcategories():
    category = request.args.get("category", "").strip()
    if not category:
        return jsonify([])
    if category == "Software/Application":
        grouped = request.args.get("grouped", "").strip().lower() in ("1", "true", "yes")
        if grouped:
            # Helpdesk form: collapse systems down to their admin-set
            # sub-category groupings, falling back to the exact system name
            # for any system that hasn't been assigned a sub-category yet —
            # so every visible system contributes something selectable.
            rows = supabase_req("GET", "/systems", params={
                "is_visible":          "eq.true",
                "is_helpdesk_visible": "eq.true",
                "order":               "sort_order.asc,name.asc",
                "select":              "id,name,system_sub_category,primary_url",
            })
            seen, items = set(), []
            for r in (rows or []):
                label = (r.get("system_sub_category") or "").strip() or (r.get("name") or "").strip()
                if label and label not in seen:
                    seen.add(label)
                    items.append({
                        "value":    label,
                        "label":    label,
                        "icon":     system_icon_url(r.get("id"), r.get("primary_url")),
                        "previews": system_preview_urls(r.get("id")),
                    })
        else:
            rows = supabase_req("GET", "/systems", params={
                "is_visible":          "eq.true",
                "is_helpdesk_visible": "eq.true",
                "order":               "sort_order.asc,name.asc",
                "select":              "id,name,primary_url",
            })
            items = [{
                "value":    r["id"],
                "label":    r["name"],
                "icon":     system_icon_url(r.get("id"), r.get("primary_url")),
                "previews": system_preview_urls(r.get("id")),
            } for r in (rows or [])]
    else:
        rows = supabase_req("GET", "/non_software_items", params={
            "category":   f"eq.{category}",
            "is_visible": "eq.true",
            "order":      "id.asc",
            "select":     "subcategory",
        })
        items = [{"value": r["subcategory"], "label": r["subcategory"]} for r in (rows or [])]
    return jsonify(items)


@public_bp.get("/api/helpdesk/request-types")
def get_helpdesk_request_types():
    category = request.args.get("category", "").strip()
    if not category:
        return jsonify([])
    rows = supabase_req("GET", "/request_type", params={
        "request_category": f"eq.{category}",
        "is_visible":       "eq.true",
        "order":            "id.asc",
        "select":           "id,request_type,business_impact,urgency",
    })
    return jsonify(rows or [])


@public_bp.post("/api/common-fixes/detect")
def detect_common_fix():
    """Live keyword check used by the IT/general helpdesk forms while the
    reporter is typing — tells them if this looks like a known issue and
    hands back the impact/urgency/priority that would be applied."""
    data        = request.get_json(silent=True) or {}
    title       = str(data.get("title") or "")
    description = str(data.get("description") or "")
    fix, count = find_matching_common_fix(title, description)
    if not fix:
        return jsonify({"matched": False})
    return jsonify({
        "matched":         True,
        "fix_name":        fix.get("fix_name"),
        "business_impact": fix.get("business_impact"),
        "urgency":         fix.get("urgency"),
        "priority":        fix.get("priority"),
        "match_count":     count,
    })


@public_bp.get("/api/general-helpdesk/categories")
def get_general_helpdesk_categories():
    group  = request.args.get("group", "").strip()
    params = {
        "order":  "category_id.asc",
        "select": "category_id,category_name,category_desc,category_group",
    }
    if group:
        params["category_group"] = f"in.({group},General)"
    else:
        params["category_group"] = "neq.IT"
    rows = supabase_req("GET", "/request_category", params=params)
    return jsonify(rows or [])


@public_bp.get("/api/general-helpdesk/request-types")
def get_general_helpdesk_request_types():
    category = request.args.get("category", "").strip()
    if not category:
        return jsonify([])
    rows = supabase_req("GET", "/request_type", params={
        "request_category": f"eq.{category}",
        "is_visible":       "eq.true",
        "order":            "id.asc",
        "select":           "id,request_type,business_impact,urgency",
    })
    return jsonify(rows or [])


@public_bp.get("/api/companies")
def get_companies():
    rows = supabase_req("GET", "/companies", params={"order": "name.asc", "select": "company_code,name"})
    return jsonify(rows or [])


@public_bp.get("/api/departments")
def get_departments():
    rows = supabase_req("GET", "/departments", params={
        "is_active": "eq.true",
        "order":     "department_name.asc",
        "select":    "department_id,department_name,department_code,systems_needed",
    })
    return jsonify(rows or [])


@public_bp.post("/api/departments")
def create_department_public():
    data = request.get_json(silent=True) or {}
    name = str(data.get("department_name", "")).strip()
    if not name or len(name) < 2:
        return jsonify({"error": "Department name is required"}), 400

    # Return existing department if the name already exists (case-insensitive)
    existing = supabase_req("GET", "/departments", params={
        "department_name": f"ilike.{name}",
        "select":          "department_id,department_name,department_code",
    })
    if existing:
        return jsonify(existing[0]), 200

    # Auto-generate a short code from the name words
    words = [w for w in re.split(r'[\s\-&/,]+', name) if w]
    base_code = (''.join(w[0] for w in words) if len(words) > 1 else words[0][:6]).upper()[:8]

    # Find a unique code
    code, suffix = base_code, 2
    while True:
        taken = supabase_req("GET", "/departments", params={
            "department_code": f"eq.{code}",
            "select":          "department_id",
        })
        if not taken:
            break
        code = f"{base_code}{suffix}"
        suffix += 1
        if suffix > 99:
            break

    try:
        rows = supabase_req("POST", "/departments",
                            data={"department_code": code, "department_name": name, "is_active": True},
                            extra_headers={"Prefer": "return=representation"})
        return jsonify(rows[0] if rows else {"department_name": name, "department_code": code}), 201
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500


@public_bp.get("/api/systems/by-tag")
def system_by_tag():
    tag = request.args.get("tag", "").strip().lower()
    if not tag:
        return jsonify({"error": "tag parameter is required"}), 400

    try:
        rows = supabase_req("GET", "/systems", params={
            "select": "id,name,primary_url,primary_label,backup_url",
            "order":  "sort_order.asc,name.asc",
        })
    except Exception:
        return jsonify({"error": "Failed to fetch systems"}), 500

    matches = []
    for row in (rows or []):
        row_tags = [t.strip().lower() for t in (row.get("tags") or "").split(",") if t.strip()]
        if tag in row_tags:
            matches.append({
                "id":            row["id"],
                "name":          row["name"],
                "primary_url":   row.get("primary_url"),
                "primary_label": row.get("primary_label"),
                "backup_url":    row.get("backup_url"),
            })

    if not matches:
        return jsonify({"error": f"No system found for tag '{tag}'"}), 404

    return jsonify(matches)


@public_bp.get("/api/public/issues/<issue_id>")
def get_public_issue(issue_id):
    rows = supabase_req("GET", "/issues", params={
        "id":     f"eq.{issue_id}",
        "select": (
            "id,ticket_number,title,description,status,priority,"
            "site_name,employee_name,company_name,department,"
            "ticket_type,request_category,request_subcategory,"
            "from_helpdesk,error_code,assigned_to,resolved_by,"
            "created_at,resolved_at,resolution_notes,attachment_urls,"
            "dev_item_id,task_id,user_task_id,epic_id,"
            "confirmed_fix,confirmed_fix_at,resolved_via_email"
        ),
    })
    if not rows:
        return jsonify({"error": "Not found"}), 404
    return jsonify(rows[0])


@public_bp.get("/api/public/issues/<issue_id>/epic")
def get_public_issue_epic(issue_id):
    rows = supabase_req("GET", "/issues", params={"id": f"eq.{issue_id}", "select": "epic_id"})
    if not rows or not rows[0].get("epic_id"):
        return jsonify({"error": "Not found"}), 404
    epic_id = rows[0]["epic_id"]
    epic_rows = supabase_req("GET", "/epics", params={
        "epic_id": f"eq.{epic_id}",
        "select":  "epic_id,epic_name,epic_status",
    })
    if not epic_rows:
        return jsonify({"error": "Epic not found"}), 404
    epic = epic_rows[0]
    epic["dev_items"] = supabase_req("GET", "/dev_items", params={
        "epic_id": f"eq.{epic_id}",
        "select":  "id,dev_item_code,title,status,dev_item_type,estimated_end_date",
        "order":   "created_at.asc",
    }) or []
    return jsonify(epic)


@public_bp.get("/epics/<epic_id>")
def epic_view(epic_id):
    return render_template("epic_view.html", epic_id=epic_id)


@public_bp.get("/api/public/epics/<epic_id>")
def get_public_epic(epic_id):
    rows = supabase_req("GET", "/epics", params={
        "epic_id": f"eq.{epic_id}",
        "select":  "epic_id,epic_code,epic_name,epic_status,epic_description,system_ids,date_created",
    })
    if not rows:
        return jsonify({"error": "Not found"}), 404
    epic = rows[0]

    sys_ids = epic.get("system_ids") or []
    if sys_ids:
        ids_csv = ",".join(str(i) for i in sys_ids)
        systems = supabase_req("GET", "/systems", params={
            "id":     f"in.({ids_csv})",
            "select": "id,name,is_wip",
        })
        epic["system_names"]   = [s["name"] for s in (systems or [])]
        epic["has_new_system"] = any(s.get("is_wip") for s in (systems or []))
    else:
        epic["system_names"]   = []
        epic["has_new_system"] = False

    epic["dev_items"] = supabase_req("GET", "/dev_items", params={
        "epic_id": f"eq.{epic_id}",
        "select":  "id,dev_item_code,title,status,dev_item_type,estimated_end_date",
        "order":   "created_at.asc",
    }) or []
    return jsonify(epic)


@public_bp.get("/api/public/epics/<epic_id>/comments")
def get_public_epic_comments(epic_id):
    try:
        entries = build_epic_comment_feed(epic_id)
        return jsonify(entries)
    except Exception as exc:
        current_app.logger.error("get_public_epic_comments failed: %s", exc)
        return jsonify({"error": "Failed to fetch comments"}), 500


@public_bp.get("/api/public/issues/<issue_id>/comments")
def get_public_issue_comments(issue_id):
    rows = supabase_req("GET", "/issue_comments", params={
        "issue_id": f"eq.{issue_id}",
        "select":   "id,username,comment,created_at",
        "order":    "created_at.asc",
    })
    return jsonify(rows or [])


def _user_account_by_email(email: str) -> dict | None:
    """Look up a gateway account matching the reporter's submitted email,
    so resolve/reopen notifications can show who they actually are instead
    of just the free-text name typed into the report form."""
    if not email:
        return None
    try:
        rows = supabase_req("GET", "/users", params={
            "email":  f"eq.{email}",
            "select": "username,display_name,first_name,last_name,department,company",
        })
    except Exception as exc:
        current_app.logger.warning("_user_account_by_email failed for '%s': %s", email, exc)
        return None
    return rows[0] if rows else None


def _reporter_label(issue: dict, account: dict | None) -> str:
    name = issue.get("employee_name") or (account or {}).get("display_name") or "The reporter"
    if account:
        tail = ", ".join(x for x in [account.get("username", ""), account.get("department", "")] if x)
        if tail:
            return f"{name} ({tail})"
    return name


def _issue_notification_recipient(issue: dict) -> str:
    """Who to email about a reporter-driven action on this issue: the
    current assignee if we can resolve their address, else the shared IT
    inbox."""
    assigned_to = issue.get("assigned_to")
    if assigned_to:
        try:
            rows = supabase_req("GET", "/users", params={
                "username": f"eq.{assigned_to}",
                "select":   "email",
            })
            if rows and rows[0].get("email"):
                return rows[0]["email"]
        except Exception as exc:
            current_app.logger.warning("_issue_notification_recipient: assignee lookup failed: %s", exc)
    return EMAIL_CONFIG.get("developer_email", "")


@public_bp.get("/api/public/issues/<issue_id>/confirm-fix")
def public_confirm_fix(issue_id):
    from config import GATEWAY_BASE_URL
    base     = (GATEWAY_BASE_URL or "").rstrip("/")
    back_url = f"{base}/admin/issues/{issue_id}"

    rows = supabase_req("GET", "/issues", params={
        "id":     f"eq.{issue_id}",
        "select": ("id,status,confirmed_fix,email,employee_name,company_name,department,"
                   "site_name,title,description,ticket_number,assigned_to"),
    })
    if not rows:
        return redirect(back_url)

    issue = rows[0]
    if issue.get("status") not in ("resolved", "closed"):
        return redirect(back_url)
    if issue.get("confirmed_fix"):
        return redirect(f"{back_url}?confirmed=1")

    supabase_req("PATCH", "/issues", data={
        "confirmed_fix":    True,
        "confirmed_fix_at": datetime.now(timezone.utc).isoformat(),
    }, params={"id": f"eq.{issue_id}"})

    reporter_account = _user_account_by_email(issue.get("email", ""))

    try:
        supabase_req("POST", "/issue_comments", data={
            "issue_id": issue_id,
            "username": (reporter_account or {}).get("username") or issue.get("employee_name") or "reporter",
            "comment":  f"{_reporter_label(issue, reporter_account)} confirmed that the fix resolved the issue.",
        }, extra_headers={"Prefer": "return=representation"})
    except Exception as exc:
        current_app.logger.warning("public_confirm_fix: comment log failed: %s", exc)

    try:
        send_issue_confirm_fix_email(issue, reporter_account, _issue_notification_recipient(issue))
    except Exception as exc:
        current_app.logger.warning("public_confirm_fix: notify failed: %s", exc)

    return redirect(f"{back_url}?confirmed=1")


@public_bp.post("/api/public/issues/<issue_id>/still-having-issues")
def public_still_having_issues(issue_id):
    body          = request.get_json(silent=True) or {}
    issue_desc    = (body.get("issue_description") or "").strip()
    confirm_steps = (body.get("confirm_steps") or "").strip()

    if not issue_desc or not confirm_steps:
        return jsonify({"error": "Both fields are required"}), 400

    rows = supabase_req("GET", "/issues", params={
        "id":     f"eq.{issue_id}",
        "select": ("id,status,description,email,employee_name,company_name,department,"
                   "site_name,title,ticket_number,assigned_to"),
    })
    if not rows:
        return jsonify({"error": "Issue not found"}), 404

    issue = rows[0]
    if issue.get("status") not in ("resolved", "closed"):
        return jsonify({"error": "Issue is not resolved"}), 400

    append_block = (
        "\n\n---\n"
        "[Reporter: Still Having Issues]\n"
        f"Issue description: {issue_desc}\n"
        f"Steps taken to confirm: {confirm_steps}"
    )
    new_description = (issue.get("description") or "") + append_block

    supabase_req("PATCH", "/issues", data={
        "status":        "open",
        "confirmed_fix": False,
        "description":   new_description,
    }, params={"id": f"eq.{issue_id}"})

    reporter_account = _user_account_by_email(issue.get("email", ""))

    try:
        supabase_req("POST", "/issue_comments", data={
            "issue_id": issue_id,
            "username": (reporter_account or {}).get("username") or issue.get("employee_name") or "reporter",
            "comment":  (
                f"{_reporter_label(issue, reporter_account)} reported still having issues after resolution "
                f"— ticket reopened.\nIssue description: {issue_desc}\nSteps taken to confirm: {confirm_steps}"
            ),
        }, extra_headers={"Prefer": "return=representation"})
    except Exception as exc:
        current_app.logger.warning("public_still_having_issues: comment log failed: %s", exc)

    try:
        from services.it_bot import notify_ticket_updated
        notify_ticket_updated({**issue, "status": "open"}, {"status": {"from": issue.get("status"), "to": "open"}})
    except Exception as exc:
        current_app.logger.warning("public_still_having_issues: bot notify failed: %s", exc)

    try:
        send_issue_reopened_email(issue, issue_desc, confirm_steps, reporter_account, _issue_notification_recipient(issue))
    except Exception as exc:
        current_app.logger.warning("public_still_having_issues: notify failed: %s", exc)

    return jsonify({"success": True})


@public_bp.get("/issues/act/<token>")
def issue_email_action_page(token):
    return render_template("issue_email_action.html", token=token)


def _resolve_assignee_display(username: str) -> str:
    if not username:
        return ""
    try:
        rows = supabase_req("GET", "/users", params={
            "username": f"eq.{username}",
            "select":   "username,first_name,last_name,display_name",
        })
    except Exception as exc:
        current_app.logger.warning("_resolve_assignee_display failed for '%s': %s", username, exc)
        return username
    if not rows:
        return username
    u = rows[0]
    return (u.get("display_name") or f"{u.get('first_name','')} {u.get('last_name','')}".strip() or u["username"])


@public_bp.get("/api/public/issues/act/<token>")
def get_issue_email_action(token):
    rows = supabase_req("GET", "/issues", params={
        "email_action_token": f"eq.{token}",
        "select": (
            "id,ticket_number,title,description,status,priority,"
            "site_name,employee_name,company_name,department,"
            "assigned_to,resolved_by,resolved_at,resolution_notes,"
            "resolution_action_ids,resolved_via_email,created_at"
        ),
    })
    if not rows:
        return jsonify({"error": "This link is invalid or has expired."}), 404

    issue = rows[0]
    issue["assignee_display_name"] = _resolve_assignee_display(issue.get("assigned_to") or "")
    issue["action_names"]          = resolve_action_names(issue.get("resolution_action_ids") or [])
    return jsonify(issue)


@public_bp.get("/api/public/issues/act/<token>/actions")
def get_issue_email_action_options(token):
    rows = supabase_req("GET", "/issues", params={"email_action_token": f"eq.{token}", "select": "id"})
    if not rows:
        return jsonify({"error": "This link is invalid or has expired."}), 404
    actions = supabase_req("GET", "/actions", params={
        "is_active": "eq.true",
        "order":     "action_id.asc",
        "select":    "action_id,action_name,action_code,action_desc",
    })
    return jsonify(actions or [])


@public_bp.post("/api/public/issues/act/<token>/resolve")
def post_issue_email_resolve(token):
    from controllers.issues import _strip_html, _cascade_linked_resolution

    body             = request.get_json(silent=True) or {}
    resolution_notes = (body.get("resolution_notes") or "").strip()
    action_ids       = [a for a in (body.get("resolution_action_ids") or []) if a]
    if not resolution_notes:
        return jsonify({"error": "Please describe how the issue was resolved."}), 400

    rows = supabase_req("GET", "/issues", params={"email_action_token": f"eq.{token}", "select": "*"})
    if not rows:
        return jsonify({"error": "This link is invalid or has expired."}), 404
    issue    = rows[0]
    issue_id = issue["id"]

    if issue.get("status") in ("resolved", "closed"):
        return jsonify({"error": "This ticket has already been resolved."}), 409

    assignee          = issue.get("assigned_to") or ""
    resolver_display  = _resolve_assignee_display(assignee) or "the assignee"

    patch = {
        "status":                "resolved",
        "resolution_notes":      resolution_notes,
        "resolved_by":           resolver_display,
        "resolved_at":           datetime.now(timezone.utc).isoformat(),
        "resolution_action_ids": action_ids,
        "resolved_via_email":    True,
    }

    try:
        supabase_req("PATCH", "/issues", data=patch, params={"id": f"eq.{issue_id}"})
    except Exception as exc:
        current_app.logger.error("post_issue_email_resolve failed: %s", exc)
        return jsonify({"error": "Failed to update the ticket"}), 500

    try:
        from services.it_bot import notify_ticket_updated, build_changes
        changes = build_changes(issue, patch)
        if changes:
            notify_ticket_updated({**issue, **patch}, changes)
    except Exception as exc:
        current_app.logger.warning("post_issue_email_resolve: bot notify failed: %s", exc)

    action_names = resolve_action_names(action_ids)
    try:
        send_issue_resolved_email(
            issue, resolution_notes, resolver_display, "resolved",
            action_names=action_names, via_email=True,
        )
    except Exception as exc:
        current_app.logger.error("post_issue_email_resolve: resolved email failed: %s", exc)

    has_linked = any([issue.get("dev_item_id"), issue.get("task_id"), issue.get("user_task_id")])
    if not has_linked:
        plain_notes   = _strip_html(resolution_notes)
        comment_parts = [f"Resolved by {resolver_display} via email response."]
        if plain_notes:
            comment_parts.append(f"\nResolution Notes:\n{plain_notes}")
        try:
            supabase_req("POST", "/issue_comments", data={
                "issue_id": issue_id,
                "username": assignee or resolver_display,
                "comment":  "\n".join(comment_parts),
            }, extra_headers={"Prefer": "return=representation"})
        except Exception as exc:
            current_app.logger.warning("post_issue_email_resolve: auto-comment failed: %s", exc)

    try:
        _cascade_linked_resolution(
            issue_id=issue_id, issue=issue, patch=patch,
            admin_username=assignee or resolver_display, new_status="resolved",
        )
    except Exception as exc:
        current_app.logger.warning("post_issue_email_resolve: cascade failed: %s", exc)

    return jsonify({"success": True})


@public_bp.post("/api/public/issues/act/<token>/comment")
def post_issue_email_comment(token):
    body    = request.get_json(silent=True) or {}
    comment = (body.get("comment") or "").strip()
    if not comment:
        return jsonify({"error": "Comment cannot be empty"}), 400

    rows = supabase_req("GET", "/issues", params={
        "email_action_token": f"eq.{token}",
        "select":             "id,assigned_to,email,employee_name,site_name,ticket_number,title,description",
    })
    if not rows:
        return jsonify({"error": "This link is invalid or has expired."}), 404
    issue    = rows[0]
    assignee = issue.get("assigned_to") or ""
    resolver_display = _resolve_assignee_display(assignee) or "the assignee"

    try:
        saved_rows = supabase_req("POST", "/issue_comments", data={
            "issue_id": issue["id"],
            "username": assignee or resolver_display,
            "comment":  comment,
        }, extra_headers={"Prefer": "return=representation"})
        saved = saved_rows[0] if saved_rows else {}
    except Exception as exc:
        current_app.logger.error("post_issue_email_comment failed: %s", exc)
        return jsonify({"error": "Failed to save comment"}), 500

    try:
        from services.mentions import notify_comment_mentions, issue_url
        label = issue.get("ticket_number") or issue["id"]
        notify_comment_mentions(comment, assignee or resolver_display, "issue", issue["id"], label, issue_url(issue["id"]))
    except Exception as exc:
        current_app.logger.warning("post_issue_email_comment: mention notify failed: %s", exc)

    try:
        send_issue_comment_email(issue, comment, resolver_display, via_email=True)
    except Exception as exc:
        current_app.logger.warning("post_issue_email_comment: notify failed: %s", exc)

    return jsonify({"success": True, "comment": saved})


@public_bp.get("/fixes/<fix_id>")
def fix_view(fix_id):
    return render_template("fix_view.html", fix_id=fix_id)


@public_bp.get("/api/public/common-fixes/<fix_id>")
def get_public_common_fix(fix_id):
    rows = supabase_req("GET", "/common_fixes", params={
        "fix_id": f"eq.{fix_id}",
        "select": "fix_id,fix_name,system_id,problem_desc,fix_description,fix_attachments,created_at",
    })
    if not rows:
        return jsonify({"error": "Not found"}), 404
    fix = rows[0]
    if fix.get("system_id"):
        systems = supabase_req("GET", "/systems", params={
            "id":     f"eq.{fix['system_id']}",
            "select": "name",
        })
        fix["system_name"] = systems[0]["name"] if systems else ""
    else:
        fix["system_name"] = ""
    return jsonify(fix)


@public_bp.get("/api/changelog")
def get_changelog():
    username = request.headers.get("X-Gateway-Username", "").strip().lower()
    if not username:
        return jsonify([])

    try:
        days = max(1, min(365, int(request.args.get("days", 30))))
    except (ValueError, TypeError):
        days = 30

    cutoff = (datetime.utcnow() - timedelta(days=days)).strftime('%Y-%m-%dT%H:%M:%SZ')

    is_privileged = False
    user_systems  = set()
    try:
        rows = supabase_req("GET", "/users", params={
            "username": f"eq.{username}",
            "select":   "username,is_admin,is_developer,is_management,systems",
        })
        if rows:
            u = rows[0]
            is_privileged = bool(u.get("is_admin") or u.get("is_developer") or u.get("is_management"))
            if not is_privileged:
                user_systems = set(u.get("systems") or [])
    except Exception:
        pass

    try:
        items = supabase_req("GET", "/dev_items", params={
            "status": "eq.done",
            "select": "id,title,description,dev_item_type,system_id,system_ids,assigned_to,resolution_action_ids,actual_end_date,created_at",
            "or":     f"(actual_end_date.gte.{cutoff},and(actual_end_date.is.null,created_at.gte.{cutoff}))",
            "order":  "actual_end_date.desc.nullslast,created_at.desc",
            "limit":  "200",
        })
    except Exception as exc:
        current_app.logger.error("get_changelog: failed to fetch dev_items: %s", exc)
        return jsonify([])

    if not items:
        return jsonify([])

    try:
        systems = supabase_req("GET", "/systems", params={"select": "id,name"})
        sys_map = {s["id"]: s["name"] for s in (systems or [])}
    except Exception:
        sys_map = {}

    # Collect all action IDs across items and resolve them in one request
    all_action_ids = list({
        aid
        for item in items
        for aid in (item.get("resolution_action_ids") or [])
        if aid
    })
    action_map = {}
    if all_action_ids:
        try:
            ids_csv = ",".join(str(i) for i in all_action_ids)
            action_rows = supabase_req("GET", "/actions", params={
                "action_id": f"in.({ids_csv})",
                "select":    "action_id,action_name",
            })
            action_map = {r["action_id"]: r["action_name"] for r in (action_rows or [])}
        except Exception:
            pass

    result = []
    for item in items:
        sid  = item.get("system_id")
        sids = item.get("system_ids") or ([sid] if sid else [])
        sys_names = [sys_map[s] for s in sids if s and s in sys_map]

        if not is_privileged:
            if not any(n in user_systems for n in sys_names):
                continue

        action_ids   = item.get("resolution_action_ids") or []
        action_names = [action_map[a] for a in action_ids if a in action_map]

        result.append({
            "id":              item["id"],
            "title":           item["title"],
            "description":     (item.get("description") or "").strip() or None,
            "type":            item.get("dev_item_type") or "",
            "systems":         sys_names,
            "assigned_to":     item.get("assigned_to") or "",
            "action_names":    action_names,
            "actual_end_date": item.get("actual_end_date"),
            "created_at":      item["created_at"],
        })
    return jsonify(result)


@public_bp.get("/dev-items/<item_id>")
def dev_item_view(item_id):
    return render_template("dev_item_view.html", item_id=item_id)


@public_bp.get("/api/public/dev-items/<item_id>")
def get_public_dev_item(item_id):
    rows = supabase_req("GET", "/dev_items", params={
        "id":     f"eq.{item_id}",
        "select": (
            "id,dev_item_code,title,description,status,dev_item_type,"
            "start_date,estimated_end_date,actual_end_date,story_points,"
            "system_ids,epic_id,assigned_to,resolution_action_ids,created_at"
        ),
    })
    if not rows:
        return jsonify({"error": "Not found"}), 404
    item = rows[0]

    sys_ids = item.get("system_ids") or []
    if sys_ids:
        ids_csv = ",".join(str(i) for i in sys_ids)
        systems = supabase_req("GET", "/systems", params={
            "id":     f"in.({ids_csv})",
            "select": "id,name",
        })
        item["system_names"] = [s["name"] for s in (systems or [])]
    else:
        item["system_names"] = []

    if item.get("epic_id"):
        epic_rows = supabase_req("GET", "/epics", params={
            "epic_id": f"eq.{item['epic_id']}",
            "select":  "epic_id,epic_code,epic_name,epic_status",
        })
        item["epic"] = epic_rows[0] if epic_rows else None
    else:
        item["epic"] = None

    item["action_names"] = resolve_action_names(item.get("resolution_action_ids") or [])

    return jsonify(item)


@public_bp.get("/api/public/dev-items/<item_id>/comments")
def get_public_dev_item_comments(item_id):
    rows = supabase_req("GET", "/dev_activity_logs", params={
        "item_id": f"eq.{item_id}",
        "select":  "id,username,message,hours_spent,created_at,attachment_urls",
        "order":   "created_at.asc",
    })
    return jsonify(rows or [])


@public_bp.get("/api/public/tasks/<task_id>")
def get_public_task(task_id):
    rows = supabase_req("GET", "/tasks", params={
        "id":     f"eq.{task_id}",
        "select": "id,task_name,task_type,status,estimated_end_date,actual_end_date,created_at",
    })
    if not rows:
        return jsonify({"error": "Not found"}), 404
    return jsonify(rows[0])


@public_bp.get("/api/public/user-tasks/<task_id>")
def get_public_user_task(task_id):
    rows = supabase_req("GET", "/user_tasks", params={
        "id":     f"eq.{task_id}",
        "select": "id,title,status,created_at",
    })
    if not rows:
        return jsonify({"error": "Not found"}), 404
    return jsonify(rows[0])


@public_bp.get("/api/health")
def health_check():
    results = []
    for check in HEALTH_CHECKS:
        api_result = {"id": check["id"], "name": check["name"], "endpoints": []}
        for ep in check["endpoints"]:
            url = check["base_url"] + ep["path"]
            try:
                resp = requests.get(url, timeout=10)
                if ep.get("parse_connections"):
                    try:
                        connections = resp.json()
                        all_ok = all(c.get("connected", False) for c in connections) if connections else False
                        api_result["endpoints"].append({
                            "path":        ep["path"],
                            "label":       ep["label"],
                            "status":      "ok" if all_ok else "error",
                            "connections": connections,
                        })
                    except Exception:
                        api_result["endpoints"].append({
                            "path":   ep["path"],
                            "label":  ep["label"],
                            "status": "error",
                            "error":  "Invalid JSON response",
                        })
                elif ep.get("parse_bc_status"):
                    try:
                        data = resp.json()
                        api_result["endpoints"].append({
                            "path":        ep["path"],
                            "label":       ep["label"],
                            "status":      "ok" if data.get("status") == "ok" else "error",
                            "http_status": resp.status_code,
                            "response":    data,
                        })
                    except Exception:
                        api_result["endpoints"].append({
                            "path":   ep["path"],
                            "label":  ep["label"],
                            "status": "error",
                            "error":  "Invalid JSON response",
                        })
                else:
                    try:
                        data = resp.json()
                    except Exception:
                        data = resp.text
                    api_result["endpoints"].append({
                        "path":        ep["path"],
                        "label":       ep["label"],
                        "status":      "ok" if resp.status_code < 400 else "error",
                        "http_status": resp.status_code,
                        "response":    data,
                    })
            except requests.Timeout:
                api_result["endpoints"].append({
                    "path":   ep["path"],
                    "label":  ep["label"],
                    "status": "timeout",
                    "error":  "Request timed out",
                })
            except Exception as exc:
                api_result["endpoints"].append({
                    "path":   ep["path"],
                    "label":  ep["label"],
                    "status": "error",
                    "error":  str(exc),
                })
        results.append(api_result)
    return jsonify(results)
