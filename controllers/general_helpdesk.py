from flask import Blueprint, render_template, request, jsonify, current_app

from config import SUPABASE_URL, SUPABASE_SERVICE_KEY, IT_BOT_TEAMS_APP_ID
from services.supabase import supabase_req
from services.email import send_helpdesk_email, send_helpdesk_confirmation_email
from services.auto_assign import apply_auto_assignment
from services.common_fix_match import apply_common_fix_match
from services.form_validation import clean_line, clean_multiline, is_valid_email, is_valid_phone, validate_attachment
from controllers.issues import _upload_issue_attachment

general_helpdesk_bp = Blueprint("general_helpdesk", __name__)


@general_helpdesk_bp.get("/general-helpdesk")
def general_helpdesk_page():
    return render_template("general_helpdesk.html", it_bot_teams_app_id=IT_BOT_TEAMS_APP_ID)


@general_helpdesk_bp.post("/api/general-helpdesk")
def api_general_helpdesk():
    _raw_dept_id = request.form.get("request_to_department_id", "").strip()
    form_data = {
        "employee_name":            clean_line(request.form.get("employee_name", ""), 150),
        "email":                    clean_line(request.form.get("email", ""), 254),
        "viber_number":             clean_line(request.form.get("viber_number", ""), 20),
        "company_name":             clean_line(request.form.get("company_name", ""), 150),
        "department":               clean_line(request.form.get("department", ""), 150),
        "ticket_type":              clean_line(request.form.get("ticket_type", ""), 50),
        "request_category":         clean_line(request.form.get("request_category", ""), 150),
        "request_type_name":        clean_line(request.form.get("request_type_name", ""), 150) or None,
        "business_impact":          clean_line(request.form.get("business_impact", ""), 20) or None,
        "urgency":                  clean_line(request.form.get("urgency", ""), 20) or None,
        "priority":                 clean_line(request.form.get("priority", ""), 10) or None,
        "title":                    clean_line(request.form.get("title", ""), 200) or None,
        "description":              clean_multiline(request.form.get("description", ""), 10000),
        "request_to_department_id": int(_raw_dept_id) if _raw_dept_id.isdigit() else None,
    }

    required = ["employee_name", "email", "viber_number", "company_name", "ticket_type", "description"]
    missing  = [k.replace("_", " ").title() for k in required if not form_data[k]]
    if missing:
        return jsonify({"success": False, "error": f"Missing: {', '.join(missing)}"}), 400

    if not is_valid_email(form_data["email"]):
        return jsonify({"success": False, "error": "Please enter a valid email address"}), 400

    if not is_valid_phone(form_data["viber_number"]):
        return jsonify({"success": False, "error": "Please enter a valid Viber/phone number"}), 400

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

    category = form_data["request_category"] or "General"

    issue_row = {
        "site_name":        category,
        "employee_name":    form_data["employee_name"],
        "company_name":     form_data["company_name"],
        "viber_number":     form_data["viber_number"],
        "email":            form_data["email"],
        "department":       form_data["department"],
        "description":      form_data["description"],
        "from_helpdesk":    True,
        "ticket_type":      form_data["ticket_type"],
        "request_category":   form_data["request_category"],
        "request_type_name":  form_data["request_type_name"],
        "business_impact":    form_data["business_impact"],
        "urgency":          form_data["urgency"],
        "priority":         form_data["priority"],
    }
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
            current_app.logger.error("General helpdesk issue save failed: %s", exc)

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
                    current_app.logger.error("General helpdesk attachment save failed: %s", exc)

        if issue_id and created_issue:
            matched_fix = apply_common_fix_match(
                issue_id, created_issue.get("title") or "", created_issue.get("description") or "")
            if matched_fix:
                for field in ("business_impact", "urgency", "priority"):
                    if field in matched_fix:
                        created_issue[field] = matched_fix[field]

        if created_issue:
            if attachment_urls:
                created_issue["attachment_urls"] = attachment_urls
            apply_auto_assignment(created_issue)

    email_attachments = [{"filename": f["filename"], "data": f["data"]} for f in raw_files]
    try:
        send_helpdesk_email(form_data, ticket_number, attachments=email_attachments, issue_id=issue_id)
    except Exception as exc:
        current_app.logger.error("send_helpdesk_email (general) failed: %s", exc)

    try:
        send_helpdesk_confirmation_email(form_data, ticket_number, issue_id=issue_id)
    except Exception as exc:
        current_app.logger.error("send_helpdesk_confirmation_email (general) failed: %s", exc)

    msg = (f"Your request {ticket_number} has been submitted. The team will be in touch shortly."
           if ticket_number else
           "Your request has been submitted. The team will be in touch shortly.")
    matched_fix_info = (
        {"fix_name": matched_fix["fix_name"], "match_count": matched_fix["match_count"]}
        if matched_fix else None
    )
    return jsonify({"success": True, "message": msg, "ticket_number": ticket_number, "matched_fix": matched_fix_info})
