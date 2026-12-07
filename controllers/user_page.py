from datetime import datetime, timezone
from flask import Blueprint, request, jsonify, render_template, current_app
from services.supabase import supabase_req
from services.guards import _require_dept_head
from services.shift import validate_shift_fields
from services.auto_assign import apply_auto_assignment

user_page_bp = Blueprint("user_page", __name__)



def _require_user():
    username = request.headers.get("X-Gateway-Username", "").strip().lower()
    if not username:
        return None, ({"error": "Authentication required"}, 401)
    try:
        rows = supabase_req("GET", "/users", params={
            "username": f"eq.{username}",
            "select":   "username",
        })
    except Exception:
        return None, ({"error": "Authentication failed"}, 500)
    if not rows:
        return None, ({"error": "User not found"}, 404)
    return rows[0]["username"], None


def _user_info(username):
    try:
        rows = supabase_req("GET", "/users", params={
            "username": f"eq.{username}",
            "select":   "username,department,email",
        })
        return rows[0] if rows else {}
    except Exception:
        return {}


def _dept_id_for(dept_name):
    if not dept_name:
        return None
    try:
        rows = supabase_req("GET", "/departments", params={
            "department_name": f"eq.{dept_name}",
            "select":          "department_id",
            "is_active":       "eq.true",
        })
        return rows[0]["department_id"] if rows else None
    except Exception:
        return None


@user_page_bp.get("/workspace")
def workspace_page():
    return render_template("user.html")


@user_page_bp.get("/api/user/issues/team")
def user_team_issues():
    username, err = _require_user()
    if err:
        return jsonify(err[0]), err[1]
    info      = _user_info(username)
    dept_name = info.get("department", "")
    dept_id   = _dept_id_for(dept_name) if dept_name else None

    team_usernames = []
    if dept_name:
        try:
            members = supabase_req("GET", "/users", params={
                "department": f"eq.{dept_name}",
                "select":     "username",
            })
            team_usernames = [m["username"] for m in (members or [])]
        except Exception:
            pass

    or_parts = []
    if dept_id:
        or_parts.append(f"request_to_department_id.eq.{dept_id}")
    if team_usernames:
        or_parts.append(f"assigned_to.in.({','.join(team_usernames)})")

    if not or_parts:
        return jsonify([])

    try:
        rows = supabase_req("GET", "/issues", params={
            "or":     f"({','.join(or_parts)})",
            "select": "id,ticket_number,title,description,status,priority,urgency,employee_name,company_name,email,created_at,assigned_to,request_category,ticket_type,from_helpdesk,confirmed_fix,confirmed_fix_at",
            "order":  "created_at.desc",
        })
        return jsonify(rows or [])
    except Exception as exc:
        current_app.logger.error("user_team_issues: %s", exc)
        return jsonify({"error": "Failed to fetch team issues"}), 500


@user_page_bp.get("/api/user/issues/mine")
def user_my_issues():
    username, err = _require_user()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/issues", params={
            "assigned_to": f"eq.{username}",
            "select":      "id,ticket_number,title,description,status,priority,urgency,employee_name,company_name,email,created_at,assigned_to,request_category,ticket_type,from_helpdesk,confirmed_fix,confirmed_fix_at",
            "order":       "created_at.desc",
        })
        return jsonify(rows or [])
    except Exception as exc:
        current_app.logger.error("user_my_issues: %s", exc)
        return jsonify({"error": "Failed to fetch assigned issues"}), 500


@user_page_bp.get("/api/user/issues/filed")
def user_filed_issues():
    username, err = _require_user()
    if err:
        return jsonify(err[0]), err[1]
    info       = _user_info(username)
    user_email = info.get("email", "")
    if not user_email:
        return jsonify([])
    try:
        rows = supabase_req("GET", "/issues", params={
            "email":  f"eq.{user_email}",
            "select": "id,ticket_number,title,description,status,priority,urgency,employee_name,company_name,email,created_at,assigned_to,request_category,ticket_type,from_helpdesk,confirmed_fix,confirmed_fix_at",
            "order":  "created_at.desc",
        })
        return jsonify(rows or [])
    except Exception as exc:
        current_app.logger.error("user_filed_issues: %s", exc)
        return jsonify({"error": "Failed to fetch filed issues"}), 500


@user_page_bp.get("/api/user/discussions")
def user_discussions():
    """Discussions the logged-in user is a named participant of, or whose
    target department matches the user's own department."""
    username, err = _require_user()
    if err:
        return jsonify(err[0]), err[1]
    info      = _user_info(username)
    dept_name = info.get("department", "")

    or_parts = [f"participants.cs.{{{username}}}"]
    if dept_name:
        or_parts.append(f"department_name.eq.{dept_name}")

    try:
        rows = supabase_req("GET", "/discussions", params={
            "or":     f"({','.join(or_parts)})",
            "select": "*",
            "order":  "created_at.desc",
        })
        return jsonify(rows or [])
    except Exception as exc:
        current_app.logger.error("user_discussions: %s", exc)
        return jsonify({"error": "Failed to fetch discussions"}), 500


@user_page_bp.get("/api/user/team")
def user_team_members():
    username, err = _require_user()
    if err:
        return jsonify(err[0]), err[1]
    info      = _user_info(username)
    dept_name = info.get("department", "")
    if not dept_name:
        return jsonify([])
    try:
        rows = supabase_req("GET", "/users", params={
            "department": f"eq.{dept_name}",
            "select":     "username,first_name,last_name,display_name,avatar_url,position,email,company,is_department_head,is_admin,is_management,shift_days,shift_start,shift_end",
            "order":      "first_name.asc",
        })
        return jsonify(rows or [])
    except Exception as exc:
        current_app.logger.error("user_team_members: %s", exc)
        return jsonify({"error": "Failed to fetch team members"}), 500


@user_page_bp.patch("/api/user/team/<string:username>/shift")
def user_update_team_member_shift(username):
    _, head_row, err = _require_dept_head()
    if err:
        return jsonify(err[0]), err[1]
    head_dept = (head_row.get("department") or "").strip()
    if not head_row.get("is_admin") and not head_row.get("is_management"):
        if not head_dept:
            return jsonify({"error": "No department assigned"}), 400
        try:
            target = supabase_req("GET", "/users", params={
                "username": f"eq.{username}",
                "select":   "department",
            })
        except Exception as exc:
            return jsonify({"error": str(exc)}), 500
        if not target or (target[0].get("department") or "").strip() != head_dept:
            return jsonify({"error": "That user is not in your department"}), 403

    data = request.get_json(silent=True) or {}
    try:
        patch = validate_shift_fields(data)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    if not patch:
        return jsonify({"error": "No valid fields to update"}), 400
    try:
        supabase_req("PATCH", "/users", data=patch, params={"username": f"eq.{username}"})
        return jsonify({"success": True})
    except Exception as exc:
        current_app.logger.error("user_update_team_member_shift: %s", exc)
        return jsonify({"error": "Failed to update shift"}), 500


@user_page_bp.get("/api/user/department")
def user_get_department():
    _, user_row, err = _require_dept_head()
    if err:
        return jsonify(err[0]), err[1]
    dept_name = (user_row.get("department") or "").strip()
    if not dept_name:
        return jsonify({"error": "No department assigned"}), 400
    try:
        rows = supabase_req("GET", "/departments", params={
            "department_name": f"eq.{dept_name}",
            "select": "department_id,department_code,department_name,department_desc,systems_needed",
        })
        return jsonify(rows[0] if rows else {})
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500


@user_page_bp.patch("/api/user/department")
def user_update_department():
    _, user_row, err = _require_dept_head()
    if err:
        return jsonify(err[0]), err[1]
    dept_name = (user_row.get("department") or "").strip()
    if not dept_name:
        return jsonify({"error": "No department assigned"}), 400
    data  = request.get_json(silent=True) or {}
    patch = {}
    if "department_name" in data:
        v = str(data["department_name"]).strip()
        if v:
            patch["department_name"] = v
    if "department_desc" in data:
        patch["department_desc"] = str(data["department_desc"]).strip() or None
    if not patch:
        return jsonify({"error": "Nothing to update"}), 400
    try:
        supabase_req("PATCH", "/departments", data=patch,
                     params={"department_name": f"eq.{dept_name}"})
        return jsonify({"success": True})
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500


@user_page_bp.get("/api/user/tasks")
def user_list_tasks():
    username, err = _require_user()
    if err:
        return jsonify(err[0]), err[1]
    scope     = request.args.get("scope", "team")
    info      = _user_info(username)
    dept_name = info.get("department", "")
    dept_id   = _dept_id_for(dept_name) if dept_name else None

    params = {"select": "*", "order": "created_at.desc"}
    if scope == "mine":
        params["created_by"] = f"eq.{username}"
    elif scope == "involved":
        params["or"] = f"(created_by.eq.{username},assigned_to.eq.{username})"
    elif dept_id:
        params["department_id"] = f"eq.{dept_id}"
    else:
        params["created_by"] = f"eq.{username}"

    try:
        rows = supabase_req("GET", "/user_tasks", params=params)
        return jsonify(rows or [])
    except Exception as exc:
        current_app.logger.error("user_list_tasks: %s", exc)
        return jsonify({"error": "Failed to fetch tasks"}), 500


@user_page_bp.post("/api/user/tasks")
def user_create_task():
    username, err = _require_user()
    if err:
        return jsonify(err[0]), err[1]
    body  = request.get_json(silent=True) or {}
    title = (body.get("title") or "").strip()
    if not title:
        return jsonify({"error": "Title is required"}), 400
    info      = _user_info(username)
    dept_name = info.get("department", "")
    dept_id   = _dept_id_for(dept_name)
    data = {
        "title":           title,
        "description":     (body.get("description") or "").strip() or None,
        "status":          "open",
        "created_by":      username,
        "department_id":   dept_id,
        "department_name": dept_name or None,
        "due_date":        body.get("due_date") or None,
    }
    try:
        rows    = supabase_req("POST", "/user_tasks", data=data,
                               extra_headers={"Prefer": "return=representation"})
        created = rows[0] if rows else data
        if created.get("id"):
            try:
                supabase_req("POST", "/task_item_logs", data={
                    "task_id":     created["id"],
                    "username":    username,
                    "from_status": None,
                    "to_status":   "open",
                })
            except Exception as exc:
                current_app.logger.warning("user_create_task: task log failed: %s", exc)
        return jsonify(created), 201
    except Exception as exc:
        current_app.logger.error("user_create_task: %s", exc)
        return jsonify({"error": "Failed to create task"}), 500


@user_page_bp.patch("/api/user/tasks/<task_id>")
def user_update_task(task_id):
    username, err = _require_user()
    if err:
        return jsonify(err[0]), err[1]
    body    = request.get_json(silent=True) or {}
    allowed = {"title", "description", "status", "due_date", "assigned_to"}
    patch   = {k: v for k, v in body.items() if k in allowed}
    if not patch:
        return jsonify({"error": "Nothing to update"}), 400

    old_status      = None
    old_assigned_to = None
    if "status" in patch or "assigned_to" in patch:
        try:
            existing = supabase_req("GET", "/user_tasks", params={"id": f"eq.{task_id}", "select": "status,assigned_to"})
            if existing:
                old_status      = existing[0].get("status")
                old_assigned_to = existing[0].get("assigned_to")
        except Exception:
            pass

    patch["updated_at"] = datetime.now(timezone.utc).isoformat()
    try:
        supabase_req("PATCH", "/user_tasks", data=patch, params={"id": f"eq.{task_id}"})
        rows = supabase_req("GET", "/user_tasks", params={"id": f"eq.{task_id}", "select": "*"})
        updated_task = rows[0] if rows else None
    except Exception as exc:
        current_app.logger.error("user_update_task: %s", exc)
        return jsonify({"error": "Failed to update task"}), 500

    new_assigned_to_val = patch.get("assigned_to")
    if "assigned_to" in patch and new_assigned_to_val and new_assigned_to_val != old_assigned_to:
        try:
            from services.mentions import workspace_url
            from services.it_bot import notify_assignment
            task_title = (updated_task or {}).get("title") or task_id
            notify_assignment(
                assigned_username=new_assigned_to_val,
                assigned_by=username,
                entity_type="task",
                entity_id=task_id,
                entity_label=task_title,
                title=task_title,
                url=workspace_url(),
            )
        except Exception as exc:
            current_app.logger.warning("user_update_task: notify_assignment failed: %s", exc)

    new_status = patch.get("status")
    if new_status and old_status != new_status:
        try:
            supabase_req("POST", "/task_item_logs", data={
                "task_id":     task_id,
                "username":    username,
                "from_status": old_status,
                "to_status":   new_status,
            })
        except Exception as exc:
            current_app.logger.warning("user_update_task: task log failed: %s", exc)
        try:
            from_lbl = old_status or "—"
            to_lbl   = new_status
            supabase_req("POST", "/task_activity_logs", data={
                "task_id":  task_id,
                "username": username,
                "message":  f"moved status from {from_lbl} to {to_lbl}",
            })
        except Exception as exc:
            current_app.logger.warning("user_update_task: activity log failed: %s", exc)

    if "assigned_to" in patch:
        try:
            assignee = patch["assigned_to"] or "unassigned"
            supabase_req("POST", "/task_activity_logs", data={
                "task_id":  task_id,
                "username": username,
                "message":  f"set assignee to {assignee}",
            })
        except Exception as exc:
            current_app.logger.warning("user_update_task: assignee log failed: %s", exc)

    if "title" in patch or "description" in patch or "due_date" in patch:
        try:
            changed = []
            if "title"       in patch: changed.append("title")
            if "description" in patch: changed.append("description")
            if "due_date"    in patch: changed.append("due date")
            supabase_req("POST", "/task_activity_logs", data={
                "task_id":  task_id,
                "username": username,
                "message":  f"updated {', '.join(changed)}",
            })
        except Exception as exc:
            current_app.logger.warning("user_update_task: edit log failed: %s", exc)

    # Cascade status and assignee changes to the linked issue
    new_status          = patch.get("status")
    assigned_to_changed = "assigned_to" in patch
    if (new_status or assigned_to_changed) and updated_task:
        try:
            new_is_terminal = False
            if new_status:
                dept_name = (updated_task.get("department_name") or "").strip()
                try:
                    sm_rows = supabase_req("GET", "/task_statuses", params={
                        "slug":            f"eq.{new_status}",
                        "scope":           "eq.department",
                        "department_name": f"eq.{dept_name}",
                        "select":          "is_terminal",
                    }) if dept_name else []
                    if not sm_rows:
                        sm_rows = supabase_req("GET", "/task_statuses", params={
                            "slug":   f"eq.{new_status}",
                            "scope":  "eq.admin",
                            "select": "is_terminal",
                        })
                    new_is_terminal = bool(sm_rows[0]["is_terminal"]) if sm_rows else False
                except Exception:
                    pass
            issue_rows = supabase_req("GET", "/issues", params={
                "user_task_id": f"eq.{task_id}",
                "select":       "id,status",
            })
            if issue_rows:
                issue       = issue_rows[0]
                issue_patch = {}
                if new_status and new_is_terminal and issue.get("status") not in ("resolved", "closed"):
                    issue_patch["status"] = "resolved"
                elif new_status and not new_is_terminal and issue.get("status") not in ("in_progress", "resolved", "closed"):
                    issue_patch["status"] = "in_progress"
                if assigned_to_changed:
                    issue_patch["assigned_to"] = patch["assigned_to"]
                if issue_patch:
                    supabase_req("PATCH", "/issues",
                                 data=issue_patch,
                                 params={"id": f"eq.{issue['id']}"})
        except Exception as exc:
            current_app.logger.warning("user_update_task: issue sync failed: %s", exc)

    return jsonify(updated_task or {"success": True})


@user_page_bp.patch("/api/user/issues/team/<issue_id>")
def user_update_team_issue(issue_id):
    username, user_row, err = _require_dept_head()
    if err:
        return jsonify(err[0]), err[1]

    dept_name = user_row.get("department", "")
    dept_id   = _dept_id_for(dept_name) if dept_name else None

    body    = request.get_json(silent=True) or {}
    allowed = {"assigned_to", "status"}
    patch   = {k: v for k, v in body.items() if k in allowed}
    if not patch:
        return jsonify({"error": "Nothing to update"}), 400

    # Resolve team scope for validation
    team_usernames = []
    if dept_name:
        try:
            members = supabase_req("GET", "/users", params={
                "department": f"eq.{dept_name}",
                "select":     "username",
            })
            team_usernames = [m["username"] for m in (members or [])]
        except Exception:
            pass

    # Verify the issue is in this dept head's scope
    try:
        iss_rows = supabase_req("GET", "/issues", params={
            "id":     f"eq.{issue_id}",
            "select": "id,request_to_department_id,assigned_to,user_task_id,ticket_number,title,description",
        })
        if not iss_rows:
            return jsonify({"error": "Issue not found"}), 404
        issue = iss_rows[0]
    except Exception as exc:
        current_app.logger.error("user_update_team_issue fetch: %s", exc)
        return jsonify({"error": "Failed to fetch issue"}), 500

    in_scope = (
        (dept_id and issue.get("request_to_department_id") == dept_id) or
        issue.get("assigned_to") in team_usernames or
        user_row.get("is_admin") or user_row.get("is_management")
    )
    if not in_scope:
        return jsonify({"error": "Issue is not in your team's scope"}), 403

    try:
        supabase_req("PATCH", "/issues", data=patch, params={"id": f"eq.{issue_id}"})
    except Exception as exc:
        current_app.logger.error("user_update_team_issue patch: %s", exc)
        return jsonify({"error": "Update failed"}), 500

    # Cascade assigned_to to linked user_task
    if "assigned_to" in patch and issue.get("user_task_id"):
        try:
            supabase_req("PATCH", "/user_tasks",
                         data={"assigned_to": patch["assigned_to"]},
                         params={"id": f"eq.{issue['user_task_id']}"})
        except Exception as exc:
            current_app.logger.warning("user_update_team_issue: user_task sync failed: %s", exc)

    new_assigned_to = patch.get("assigned_to")
    if "assigned_to" in patch and new_assigned_to and new_assigned_to != issue.get("assigned_to"):
        try:
            from services.mentions import issue_url
            from services.it_bot import notify_assignment
            label = issue.get("ticket_number") or issue_id
            notify_assignment(
                assigned_username=new_assigned_to,
                assigned_by=username,
                entity_type="issue",
                entity_id=issue_id,
                entity_label=label,
                title=issue.get("title") or (issue.get("description") or "")[:80],
                url=issue_url(issue_id),
            )
        except Exception as exc:
            current_app.logger.warning("user_update_team_issue: notify_assignment failed: %s", exc)

    return jsonify({"success": True})


@user_page_bp.get("/api/user/tasks/<task_id>/activity")
def user_task_activity(task_id):
    username, err = _require_user()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/task_activity_logs", params={
            "task_id": f"eq.{task_id}",
            "order":   "created_at.desc",
            "select":  "*",
        })
        return jsonify(rows or [])
    except Exception as exc:
        current_app.logger.error("user_task_activity: %s", exc)
        return jsonify([])


@user_page_bp.delete("/api/user/tasks/<task_id>")
def user_delete_task(task_id):
    username, err = _require_user()
    if err:
        return jsonify(err[0]), err[1]
    try:
        supabase_req("DELETE", "/user_tasks", params={"id": f"eq.{task_id}"})
        return jsonify({"success": True})
    except Exception as exc:
        current_app.logger.error("user_delete_task: %s", exc)
        return jsonify({"error": "Failed to delete task"}), 500


@user_page_bp.post("/api/user/issues/<issue_id>/reopen")
def user_reopen_issue(issue_id):
    username, err = _require_user()
    if err:
        return jsonify(err[0]), err[1]

    body   = request.get_json(silent=True) or {}
    reason = (body.get("reason") or "").strip()
    if not reason:
        return jsonify({"error": "Reason is required"}), 400

    # Fetch original issue with all fields needed to create the follow-up
    try:
        rows = supabase_req("GET", "/issues", params={
            "id":     f"eq.{issue_id}",
            "select": "id,ticket_number,title,description,status,employee_name,company_name,"
                      "viber_number,email,department,site_name,request_to_department_id,"
                      "ticket_type,request_category,from_helpdesk,urgency,priority",
        })
    except Exception as exc:
        current_app.logger.error("user_reopen_issue: fetch failed: %s", exc)
        return jsonify({"error": "Failed to fetch issue"}), 500

    if not rows:
        return jsonify({"error": "Issue not found"}), 404

    original = rows[0]
    if original.get("status") not in ("resolved", "closed"):
        return jsonify({"error": "Only resolved or closed issues can be reopened"}), 400

    orig_ticket = original.get("ticket_number") or issue_id[:8]
    orig_title  = (original.get("title") or original.get("description") or "")[:80].strip()

    new_issue = {
        "employee_name":   original.get("employee_name") or "",
        "company_name":    original.get("company_name")  or "",
        "viber_number":    original.get("viber_number")  or "",
        "email":           original.get("email")         or "",
        "department":      original.get("department")    or "",
        "site_name":       original.get("site_name")     or "",
        "title":           f"RE: {orig_title}" if orig_title else f"Follow-up for {orig_ticket}",
        "description":     reason,
        "linked_issue_id": issue_id,
        "from_helpdesk":   bool(original.get("from_helpdesk")),
    }
    if original.get("request_to_department_id"):
        new_issue["request_to_department_id"] = original["request_to_department_id"]
    if original.get("ticket_type"):
        new_issue["ticket_type"] = original["ticket_type"]
    if original.get("request_category"):
        new_issue["request_category"] = original["request_category"]
    if original.get("urgency"):
        new_issue["urgency"] = original["urgency"]
    if original.get("priority"):
        new_issue["priority"] = original["priority"]

    try:
        created = supabase_req("POST", "/issues", data=new_issue,
                               extra_headers={"Prefer": "return=representation"})
    except Exception as exc:
        current_app.logger.error("user_reopen_issue: create failed: %s", exc)
        return jsonify({"error": "Failed to create follow-up issue"}), 500

    if not created:
        return jsonify({"error": "Issue creation returned no data"}), 500

    new_issue_data = apply_auto_assignment(created[0])
    new_ticket     = new_issue_data.get("ticket_number")

    # Log a comment on the original issue so its activity feed shows the reopen
    try:
        note = f"Follow-up ticket {new_ticket} opened by {username}: {reason[:200]}"
        supabase_req("POST", "/issue_comments", data={
            "issue_id": issue_id,
            "username": username,
            "comment":  note,
        })
    except Exception as exc:
        current_app.logger.warning("user_reopen_issue: comment log failed: %s", exc)

    # Notify IT bot
    try:
        from services.it_bot import notify_ticket_created
        notify_ticket_created(new_issue_data)
    except Exception as exc:
        current_app.logger.warning("user_reopen_issue: it_bot notify failed: %s", exc)

    return jsonify({
        "success":       True,
        "ticket_number": new_ticket,
        "issue_id":      new_issue_data.get("id"),
    }), 201
