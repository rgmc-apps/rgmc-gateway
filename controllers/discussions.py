from datetime import datetime, timezone
from flask import Blueprint, request, jsonify, current_app

from services.supabase import supabase_req
from services.guards import _require_admin, _require_developer, _require_discussion_access
from services.discussions import add_discussion_comment, build_discussion_comment_feed

discussions_bp = Blueprint("discussions", __name__)

_STATUSES = ("pending", "scheduled", "cancelled", "finished")


def _display_name_for(username: str) -> str:
    from controllers.developer import _display_name_for as _impl
    return _impl(username)


@discussions_bp.get("/api/discussions")
def list_discussions():
    _, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/discussions", params={"select": "*", "order": "created_at.desc"})
        return jsonify(rows or [])
    except Exception as exc:
        current_app.logger.error("list_discussions failed: %s", exc)
        return jsonify({"error": "Failed to fetch discussions"}), 500


@discussions_bp.post("/api/discussions")
def create_discussion():
    admin_username, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]
    data = request.get_json(silent=True) or {}
    title = (data.get("title") or "").strip()
    if not title:
        return jsonify({"error": "Title is required"}), 400

    raw_participants = data.get("participants") or []
    participants = list(dict.fromkeys(p for p in raw_participants if p)) if isinstance(raw_participants, list) else []

    department_name = (data.get("department_name") or "").strip() or None
    department_id = None
    if department_name:
        from controllers.user_page import _dept_id_for
        department_id = _dept_id_for(department_name)

    scheduled_at = data.get("scheduled_at") or None
    payload = {
        "title":           title,
        "description":     (data.get("description") or "").strip() or None,
        "status":          "scheduled" if scheduled_at else "pending",
        "scheduled_at":    scheduled_at,
        "participants":    participants,
        "department_id":   department_id,
        "department_name": department_name,
        "created_by":      admin_username,
    }
    try:
        rows = supabase_req("POST", "/discussions", data=payload)
        discussion = rows[0] if rows else {}
    except Exception as exc:
        current_app.logger.error("create_discussion failed: %s", exc)
        return jsonify({"error": "Failed to create discussion"}), 500

    if discussion.get("id"):
        try:
            add_discussion_comment(discussion["id"], admin_username,
                                    f"{_display_name_for(admin_username)} created this discussion.")
        except Exception as exc:
            current_app.logger.warning("create_discussion comment failed: %s", exc)
    return jsonify(discussion), 201


@discussions_bp.route("/api/discussions/<discussion_id>", methods=["PATCH"])
def update_discussion(discussion_id):
    admin_username, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]
    data = request.get_json(silent=True) or {}
    allowed = {"title", "description", "participants", "department_name"}
    patch = {k: v for k, v in data.items() if k in allowed}
    if "participants" in patch:
        raw = patch["participants"] or []
        patch["participants"] = list(dict.fromkeys(p for p in raw if p)) if isinstance(raw, list) else []
    if "department_name" in patch:
        from controllers.user_page import _dept_id_for
        dept_name = (patch["department_name"] or "").strip() or None
        patch["department_name"] = dept_name
        patch["department_id"] = _dept_id_for(dept_name) if dept_name else None
    if not patch:
        return jsonify({"error": "No valid fields to update"}), 400
    patch["updated_at"] = datetime.now(timezone.utc).isoformat()
    try:
        rows = supabase_req("PATCH", "/discussions", data=patch, params={"id": f"eq.{discussion_id}"})
        return jsonify(rows[0] if rows else {})
    except Exception as exc:
        current_app.logger.error("update_discussion failed: %s", exc)
        return jsonify({"error": "Failed to update discussion"}), 500


@discussions_bp.delete("/api/discussions/<discussion_id>")
def delete_discussion(discussion_id):
    _, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]
    try:
        supabase_req("DELETE", "/discussions", params={"id": f"eq.{discussion_id}"})
        return jsonify({"success": True})
    except Exception as exc:
        current_app.logger.error("delete_discussion failed: %s", exc)
        return jsonify({"error": "Failed to delete discussion"}), 500


def _get_discussion_or_404(discussion_id):
    rows = supabase_req("GET", "/discussions", params={"id": f"eq.{discussion_id}", "select": "*"})
    return rows[0] if rows else None


@discussions_bp.post("/api/discussions/<discussion_id>/schedule")
def schedule_discussion(discussion_id):
    admin_username, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]
    scheduled_at = (request.get_json(silent=True) or {}).get("scheduled_at")
    if not scheduled_at:
        return jsonify({"error": "scheduled_at is required"}), 400
    try:
        rows = supabase_req("PATCH", "/discussions", data={
            "status": "scheduled", "scheduled_at": scheduled_at,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }, params={"id": f"eq.{discussion_id}"})
    except Exception as exc:
        current_app.logger.error("schedule_discussion failed: %s", exc)
        return jsonify({"error": "Failed to schedule discussion"}), 500
    try:
        add_discussion_comment(discussion_id, admin_username,
                                f"{_display_name_for(admin_username)} scheduled this discussion for {scheduled_at}.")
    except Exception as exc:
        current_app.logger.warning("schedule_discussion comment failed: %s", exc)
    return jsonify(rows[0] if rows else {})


@discussions_bp.post("/api/discussions/<discussion_id>/postpone")
def postpone_discussion(discussion_id):
    admin_username, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]
    new_time = (request.get_json(silent=True) or {}).get("scheduled_at")
    if not new_time:
        return jsonify({"error": "scheduled_at is required"}), 400
    discussion = _get_discussion_or_404(discussion_id)
    if not discussion:
        return jsonify({"error": "Discussion not found"}), 404
    old_time = discussion.get("scheduled_at")
    try:
        rows = supabase_req("PATCH", "/discussions", data={
            "status": "scheduled", "scheduled_at": new_time,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }, params={"id": f"eq.{discussion_id}"})
    except Exception as exc:
        current_app.logger.error("postpone_discussion failed: %s", exc)
        return jsonify({"error": "Failed to postpone discussion"}), 500
    try:
        add_discussion_comment(discussion_id, admin_username,
                                f"{_display_name_for(admin_username)} postponed this discussion"
                                f"{f' from {old_time}' if old_time else ''} to {new_time}.")
    except Exception as exc:
        current_app.logger.warning("postpone_discussion comment failed: %s", exc)
    return jsonify(rows[0] if rows else {})


@discussions_bp.post("/api/discussions/<discussion_id>/cancel")
def cancel_discussion(discussion_id):
    admin_username, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("PATCH", "/discussions", data={
            "status": "cancelled", "updated_at": datetime.now(timezone.utc).isoformat(),
        }, params={"id": f"eq.{discussion_id}"})
    except Exception as exc:
        current_app.logger.error("cancel_discussion failed: %s", exc)
        return jsonify({"error": "Failed to cancel discussion"}), 500
    try:
        add_discussion_comment(discussion_id, admin_username,
                                f"{_display_name_for(admin_username)} cancelled this discussion.")
    except Exception as exc:
        current_app.logger.warning("cancel_discussion comment failed: %s", exc)
    return jsonify(rows[0] if rows else {})


@discussions_bp.post("/api/discussions/<discussion_id>/finish")
def finish_discussion(discussion_id):
    admin_username, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("PATCH", "/discussions", data={
            "status": "finished", "updated_at": datetime.now(timezone.utc).isoformat(),
        }, params={"id": f"eq.{discussion_id}"})
    except Exception as exc:
        current_app.logger.error("finish_discussion failed: %s", exc)
        return jsonify({"error": "Failed to finish discussion"}), 500
    try:
        add_discussion_comment(discussion_id, admin_username,
                                f"{_display_name_for(admin_username)} marked this discussion as finished.")
    except Exception as exc:
        current_app.logger.warning("finish_discussion comment failed: %s", exc)
    return jsonify(rows[0] if rows else {})


@discussions_bp.get("/api/discussions/<discussion_id>/comments")
def get_discussion_comments(discussion_id):
    _, _, err = _require_discussion_access(discussion_id)
    if err:
        return jsonify(err[0]), err[1]
    try:
        return jsonify(build_discussion_comment_feed(discussion_id))
    except Exception as exc:
        current_app.logger.error("get_discussion_comments failed: %s", exc)
        return jsonify({"error": "Failed to fetch comments"}), 500


@discussions_bp.post("/api/discussions/<discussion_id>/comments")
def post_discussion_comment(discussion_id):
    username, _, err = _require_discussion_access(discussion_id)
    if err:
        return jsonify(err[0]), err[1]
    comment = ((request.get_json(silent=True) or {}).get("comment") or "").strip()
    if not comment:
        return jsonify({"error": "Comment is required"}), 400
    try:
        add_discussion_comment(discussion_id, username, comment)
    except Exception as exc:
        current_app.logger.error("post_discussion_comment failed: %s", exc)
        return jsonify({"error": "Failed to post comment"}), 500
    try:
        from services.mentions import notify_comment_mentions, workspace_url
        label = f"discussion #{discussion_id[:8]}"
        notify_comment_mentions(comment, username, "discussion", discussion_id, label, workspace_url())
    except Exception as exc:
        current_app.logger.warning("discussion comment mention notify failed: %s", exc)
    return jsonify({"success": True}), 201


@discussions_bp.post("/api/discussions/<discussion_id>/promote-epic")
def promote_discussion_to_epic(discussion_id):
    admin_username, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]
    discussion = _get_discussion_or_404(discussion_id)
    if not discussion:
        return jsonify({"error": "Discussion not found"}), 404
    if discussion.get("promoted_epic_id"):
        return jsonify({"error": "Already promoted to an epic"}), 409

    epic_data = {
        "epic_name":        discussion["title"],
        "epic_description": discussion.get("description"),
        "epic_status":      "planning",
        "is_active":        True,
        "participants":     discussion.get("participants") or [],
    }
    try:
        new_epic = supabase_req("POST", "/epics", data=epic_data)
    except Exception as exc:
        current_app.logger.error("promote_discussion_to_epic failed: %s", exc)
        return jsonify({"error": "Failed to create epic"}), 500
    epic = new_epic[0] if new_epic else {}
    epic_id = epic.get("epic_id")
    if epic_id:
        try:
            supabase_req("PATCH", "/discussions", data={"promoted_epic_id": epic_id},
                         params={"id": f"eq.{discussion_id}"})
        except Exception as exc:
            current_app.logger.error("promote_discussion_to_epic link failed: %s", exc)
        try:
            add_discussion_comment(discussion_id, admin_username,
                                    f"{_display_name_for(admin_username)} promoted this discussion to "
                                    f"Epic \"{discussion['title']}\" ({epic.get('epic_code', '')}).")
        except Exception as exc:
            current_app.logger.warning("promote_discussion_to_epic comment failed: %s", exc)
    return jsonify({"success": True, "epic_id": epic_id})


@discussions_bp.post("/api/discussions/<discussion_id>/promote-dev-item")
def promote_discussion_to_dev_item(discussion_id):
    admin_username, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]
    discussion = _get_discussion_or_404(discussion_id)
    if not discussion:
        return jsonify({"error": "Discussion not found"}), 404
    if discussion.get("promoted_dev_item_id"):
        return jsonify({"error": "Already promoted to a dev item"}), 409

    participants = discussion.get("participants") or []
    item_data = {
        "title":       discussion["title"],
        "description": discussion.get("description"),
        "status":      "pending",
        "created_by":  admin_username,
        "assigned_to": participants[0] if participants else admin_username,
    }
    try:
        new_item = supabase_req("POST", "/dev_items", data=item_data)
    except Exception as exc:
        current_app.logger.error("promote_discussion_to_dev_item failed: %s", exc)
        return jsonify({"error": "Failed to create dev item"}), 500
    item = new_item[0] if new_item else {}
    item_id = item.get("id")
    if item_id:
        try:
            supabase_req("PATCH", "/discussions", data={"promoted_dev_item_id": item_id},
                         params={"id": f"eq.{discussion_id}"})
        except Exception as exc:
            current_app.logger.error("promote_discussion_to_dev_item link failed: %s", exc)
        try:
            add_discussion_comment(discussion_id, admin_username,
                                    f"{_display_name_for(admin_username)} promoted this discussion to "
                                    f"Dev Item \"{discussion['title']}\" ({item.get('dev_item_code', '')}).")
        except Exception as exc:
            current_app.logger.warning("promote_discussion_to_dev_item comment failed: %s", exc)
    return jsonify({"success": True, "dev_item_id": item_id})


@discussions_bp.post("/api/discussions/<discussion_id>/promote-task")
def promote_discussion_to_task(discussion_id):
    admin_username, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]
    discussion = _get_discussion_or_404(discussion_id)
    if not discussion:
        return jsonify({"error": "Discussion not found"}), 404
    if discussion.get("promoted_task_id"):
        return jsonify({"error": "Already promoted to a task"}), 409

    participants = discussion.get("participants") or []
    task_data = {
        "task_name":   discussion["title"],
        "description": discussion.get("description"),
        "status":      "open",
        "is_active":   True,
        "created_by":  admin_username,
        "assigned_to": participants[0] if participants else admin_username,
    }
    try:
        new_task = supabase_req("POST", "/tasks", data=task_data)
    except Exception as exc:
        current_app.logger.error("promote_discussion_to_task failed: %s", exc)
        return jsonify({"error": "Failed to create task"}), 500
    task = new_task[0] if new_task else {}
    task_id = task.get("id")
    if task_id:
        try:
            supabase_req("PATCH", "/discussions", data={"promoted_task_id": task_id},
                         params={"id": f"eq.{discussion_id}"})
        except Exception as exc:
            current_app.logger.error("promote_discussion_to_task link failed: %s", exc)
        try:
            add_discussion_comment(discussion_id, admin_username,
                                    f"{_display_name_for(admin_username)} promoted this discussion to "
                                    f"Task \"{discussion['title']}\".")
        except Exception as exc:
            current_app.logger.warning("promote_discussion_to_task comment failed: %s", exc)
    return jsonify({"success": True, "task_id": task_id})


@discussions_bp.post("/api/discussions/<discussion_id>/create-dev-items")
def create_discussion_dev_items(discussion_id):
    dev_username, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    discussion = _get_discussion_or_404(discussion_id)
    if not discussion:
        return jsonify({"error": "Discussion not found"}), 404
    body = request.get_json(silent=True) or {}
    usernames = body.get("usernames") or discussion.get("participants") or []
    usernames = [u for u in usernames if u]
    if not usernames:
        return jsonify({"error": "No participants to create dev items for"}), 400

    created = []
    for username in usernames:
        try:
            rows = supabase_req("POST", "/dev_items", data={
                "title":         discussion["title"],
                "description":   discussion.get("description"),
                "status":        "pending",
                "dev_item_type": "Discussion",
                "created_by":    dev_username,
                "assigned_to":   username,
            })
            if rows:
                created.append(rows[0])
                try:
                    from services.mentions import developer_board_url
                    from services.it_bot import notify_assignment
                    notify_assignment(
                        assigned_username=username, assigned_by=dev_username,
                        entity_type="dev_item", entity_id=rows[0]["id"],
                        entity_label=rows[0].get("dev_item_code") or discussion["title"],
                        title=discussion["title"], url=developer_board_url(),
                    )
                except Exception as exc:
                    current_app.logger.warning("create_discussion_dev_items notify failed: %s", exc)
        except Exception as exc:
            current_app.logger.error("create_discussion_dev_items failed for %s: %s", username, exc)

    try:
        names = ", ".join(_display_name_for(u) for u in usernames)
        add_discussion_comment(discussion_id, dev_username,
                                f"{_display_name_for(dev_username)} created {len(created)} dev item(s) "
                                f"from this discussion for: {names}.")
    except Exception as exc:
        current_app.logger.warning("create_discussion_dev_items comment failed: %s", exc)
    return jsonify({"success": True, "created": created}), 201


@discussions_bp.post("/api/discussions/<discussion_id>/create-tasks")
def create_discussion_tasks(discussion_id):
    admin_username, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]
    discussion = _get_discussion_or_404(discussion_id)
    if not discussion:
        return jsonify({"error": "Discussion not found"}), 404
    body = request.get_json(silent=True) or {}
    usernames = body.get("usernames") or discussion.get("participants") or []
    usernames = [u for u in usernames if u]
    if not usernames:
        return jsonify({"error": "No participants to create tasks for"}), 400

    created = []
    for username in usernames:
        try:
            rows = supabase_req("POST", "/tasks", data={
                "task_name":   discussion["title"],
                "description": discussion.get("description"),
                "status":      "open",
                "is_active":   True,
                "created_by":  admin_username,
                "assigned_to": username,
            })
            if rows:
                created.append(rows[0])
        except Exception as exc:
            current_app.logger.error("create_discussion_tasks failed for %s: %s", username, exc)

    try:
        names = ", ".join(_display_name_for(u) for u in usernames)
        add_discussion_comment(discussion_id, admin_username,
                                f"{_display_name_for(admin_username)} created {len(created)} task(s) "
                                f"from this discussion for: {names}.")
    except Exception as exc:
        current_app.logger.warning("create_discussion_tasks comment failed: %s", exc)
    return jsonify({"success": True, "created": created}), 201
