from datetime import datetime, timezone, timedelta
from flask import Blueprint, request, jsonify, render_template, current_app

from config import GATEWAY_BASE_URL
from services.supabase import supabase_req, resolve_action_names
from services.guards import _require_developer, _require_admin
from services.sites import _invalidate_sites_cache, ping_system_by_id, SystemNotFoundError
from services.email import send_issue_resolved_email, send_epic_item_created_email, send_epic_item_done_email, send_epic_approval_decision_email, send_comment_notification_email
from services.epics import build_epic_comment_feed, add_epic_participant
from services.dev_performance import build_dev_performance_report
from services import github as github_service

developer_bp = Blueprint("developer", __name__)

_DEV_STATUS_LABEL = {
    "pending": "Pending",
    "ongoing": "Ongoing",
    "coding":  "Coding",
    "testing": "Testing",
    "done":    "Done",
}


def _display_name_for(username: str) -> str:
    try:
        rows = supabase_req("GET", "/users", params={
            "username": f"eq.{username}",
            "select":   "first_name,last_name,display_name",
        })
        if rows:
            u = rows[0]
            return (
                u.get("display_name") or
                f"{u.get('first_name') or ''} {u.get('last_name') or ''}".strip() or
                username
            )
    except Exception:
        pass
    return username


def _sync_system_wip_from_epics(system_ids) -> None:
    """For each system id, clear its WIP flag once every epic linked to it is Done.

    Systems created from the epic "New System" modal start out as WIP (see
    dev_create_system). This closes the loop: once all epics referencing a
    system reach epic_status 'done', the system is no longer "work in progress".
    """
    for sid in (system_ids or []):
        if not sid:
            continue
        try:
            linked_epics = supabase_req("GET", "/epics", params={
                "system_ids": f"cs.{{{sid}}}",
                "select":     "epic_status",
            }) or []
            if linked_epics and all(e.get("epic_status") == "done" for e in linked_epics):
                supabase_req("PATCH", "/systems", data={"is_wip": False}, params={
                    "id":     f"eq.{sid}",
                    "is_wip": "eq.true",
                })
        except Exception as exc:
            current_app.logger.warning("_sync_system_wip_from_epics failed for system %s: %s", sid, exc)


@developer_bp.get("/developer")
def developer_page():
    return render_template("developer.html")


@developer_bp.get("/api/dev/items")
def dev_get_items():
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/dev_items", params={
            "select": "*",
            "order":  "created_at.asc",
        })
        return jsonify(rows)
    except Exception as exc:
        current_app.logger.error("dev_get_items failed: %s", exc)
        return jsonify({"error": "Failed to fetch items"}), 500


@developer_bp.post("/api/dev/items")
def dev_create_item():
    username, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    data  = request.get_json(silent=True) or {}
    title = (data.get("title") or "").strip()
    if not title:
        return jsonify({"error": "Title is required"}), 400
    raw_ids    = data.get("system_ids") or []
    system_ids = [s for s in raw_ids if s] if isinstance(raw_ids, list) else []
    system_id  = system_ids[0] if len(system_ids) == 1 else None
    raw_status = (data.get("status") or "pending").strip()
    if raw_status not in ("pending", "ongoing", "coding", "testing", "done"):
        raw_status = "pending"
    assigned_to = (data.get("assigned_to") or "").strip() or username
    raw_sp = data.get("story_points")
    try:
        story_points = float(raw_sp) if raw_sp not in (None, "") else None
    except (TypeError, ValueError):
        story_points = None
    item = {
        "title":              title,
        "description":        (data.get("description") or "").strip() or None,
        "status":             raw_status,
        "system_id":          system_id,
        "system_ids":         system_ids or None,
        "start_date":         data.get("start_date") or None,
        "estimated_end_date": data.get("estimated_end_date") or None,
        "dev_item_type":      (data.get("dev_item_type") or "").strip() or None,
        "epic_id":            data.get("epic_id") or None,
        "is_parked":          bool(data.get("is_parked", False)),
        "is_recurring":       bool(data.get("is_recurring", False)),
        "story_points":       story_points,
        "created_by":         username,
        "assigned_to":        assigned_to,
    }
    try:
        rows    = supabase_req("POST", "/dev_items", data=item)
        created = rows[0] if rows else {}
        if created.get("id"):
            try:
                supabase_req("POST", "/dev_item_logs", data={
                    "item_id":     created["id"],
                    "username":    username,
                    "from_status": None,
                    "to_status":   "pending",
                })
            except Exception as exc:
                current_app.logger.warning("dev_create_item: movement log failed: %s", exc)
        if created.get("id") and assigned_to != username:
            try:
                from services.mentions import developer_board_url
                from services.it_bot import notify_assignment
                notify_assignment(
                    assigned_username=assigned_to,
                    assigned_by=username,
                    entity_type="dev_item",
                    entity_id=created["id"],
                    entity_label=created.get("dev_item_code") or title,
                    title=title,
                    url=developer_board_url(),
                )
            except Exception as exc:
                current_app.logger.warning("dev_create_item: notify_assignment failed: %s", exc)
        if created.get("id") and created.get("epic_id"):
            try:
                epic_rows = supabase_req("GET", "/epics", params={
                    "epic_id": f"eq.{created['epic_id']}",
                    "select":  "epic_id,epic_name,reporter_name,reporter_email",
                })
                epic_row = epic_rows[0] if epic_rows else None
                if epic_row and epic_row.get("reporter_email"):
                    send_epic_item_created_email(epic_row, created, _display_name_for(username))
            except Exception as exc:
                current_app.logger.warning("dev_create_item: epic item-created notify failed: %s", exc)
            if created.get("assigned_to"):
                try:
                    add_epic_participant(created["epic_id"], created["assigned_to"])
                except Exception as exc:
                    current_app.logger.warning("dev_create_item: add_epic_participant failed: %s", exc)
        return jsonify(created), 201
    except Exception as exc:
        current_app.logger.error("dev_create_item failed: %s", exc)
        return jsonify({"error": "Failed to create item"}), 500


@developer_bp.route("/api/dev/items/<string:item_id>", methods=["PATCH"])
def dev_update_item(item_id):
    dev_username, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    data    = request.get_json(silent=True) or {}
    remarks = (data.get("remarks") or "").strip()
    allowed = {"title", "description", "status", "system_id", "system_ids", "start_date", "estimated_end_date", "actual_end_date", "dev_item_type", "resolution_action_ids", "resolution_attachment_urls", "epic_id", "is_parked", "is_recurring", "assigned_to", "story_points"}
    patch   = {k: v for k, v in data.items() if k in allowed}
    if "system_ids" in patch:
        ids = [s for s in (patch["system_ids"] or []) if s]
        patch["system_ids"] = ids or None
        patch["system_id"]  = ids[0] if len(ids) == 1 else None
    if "status" in patch and patch["status"] not in ("pending", "ongoing", "coding", "testing", "done"):
        return jsonify({"error": "Invalid status"}), 400
    if not patch:
        return jsonify({"error": "No valid fields to update"}), 400

    old_status      = None
    old_assigned_to = None
    existing        = None
    if "status" in patch or "assigned_to" in patch:
        try:
            existing = supabase_req("GET", "/dev_items", params={
                "id":     f"eq.{item_id}",
                "select": "status,assigned_to,dev_item_code,title",
            })
            if existing:
                old_status      = existing[0].get("status")
                old_assigned_to = existing[0].get("assigned_to")
        except Exception:
            existing = None

    becoming_done = patch.get("status") == "done" and old_status != "done"

    new_assigned_to = patch.get("assigned_to")
    notify_assigned = (
        "assigned_to" in patch
        and new_assigned_to
        and new_assigned_to != old_assigned_to
    )

    patch["updated_at"] = datetime.now(timezone.utc).isoformat()
    try:
        rows = supabase_req("PATCH", "/dev_items", data=patch, params={"id": f"eq.{item_id}"})
    except Exception as exc:
        current_app.logger.error("dev_update_item failed: %s", exc)
        return jsonify({"error": "Failed to update item"}), 500

    if rows and ("epic_id" in patch or "assigned_to" in patch):
        updated = rows[0]
        if updated.get("epic_id") and updated.get("assigned_to"):
            try:
                add_epic_participant(updated["epic_id"], updated["assigned_to"])
            except Exception as exc:
                current_app.logger.warning("dev_update_item: add_epic_participant failed: %s", exc)

    if notify_assigned:
        try:
            from services.mentions import developer_board_url
            from services.it_bot import notify_assignment
            item_label = (existing[0].get("dev_item_code") if existing else None) or item_id
            item_title = patch.get("title") or (existing[0].get("title") if existing else None) or item_label
            notify_assignment(
                assigned_username=new_assigned_to,
                assigned_by=dev_username,
                entity_type="dev_item",
                entity_id=item_id,
                entity_label=item_label,
                title=item_title,
                url=developer_board_url(),
            )
        except Exception as exc:
            current_app.logger.warning("dev_update_item: notify_assignment failed: %s", exc)

    # Log status movement
    new_status = patch.get("status")
    if new_status and old_status != new_status:
        try:
            supabase_req("POST", "/dev_item_logs", data={
                "item_id":     item_id,
                "username":    dev_username,
                "from_status": old_status,
                "to_status":   new_status,
            })
        except Exception as exc:
            current_app.logger.warning("dev_update_item: movement log failed: %s", exc)
        try:
            from_lbl = _DEV_STATUS_LABEL.get(old_status, old_status) if old_status else "—"
            to_lbl   = _DEV_STATUS_LABEL.get(new_status, new_status)
            supabase_req("POST", "/dev_activity_logs", data={
                "item_id":  item_id,
                "username": dev_username,
                "message":  f"{dev_username} moved this from {from_lbl} to {to_lbl}",
            })
        except Exception as exc:
            current_app.logger.warning("dev_update_item: activity log failed: %s", exc)

    if new_status and old_status != new_status:
        try:
            linked = supabase_req("GET", "/issues", params={
                "dev_item_id": f"eq.{item_id}",
                "select":      "*",
            })
            if linked:
                resolver_name = ""
                if becoming_done:
                    dev_row = supabase_req("GET", "/users", params={
                        "username": f"eq.{dev_username}",
                        "select":   "first_name,last_name",
                    })
                    if dev_row:
                        u = dev_row[0]
                        resolver_name = f"{u.get('first_name') or ''} {u.get('last_name') or ''}".strip() or dev_username
                dev_action_ids  = data.get("resolution_action_ids") or []
                dev_attach_urls = [u for u in (data.get("resolution_attachment_urls") or []) if u]
                _dup_status_map = {
                    "pending": "open",
                    "ongoing": "in_progress",
                    "coding":  "in_progress",
                    "testing": "in_progress",
                }
                for issue in linked:
                    if issue.get("status") in ("resolved", "closed"):
                        continue
                    if becoming_done:
                        issue_patch = {
                            "status":                     "resolved",
                            "resolution_notes":           remarks or None,
                            "resolved_by":                resolver_name or None,
                            "resolved_at":                datetime.now(timezone.utc).isoformat(),
                            "resolution_action_ids":      dev_action_ids or None,
                            "resolution_attachment_urls": dev_attach_urls or None,
                        }
                        supabase_req("PATCH", "/issues", data=issue_patch, params={"id": f"eq.{issue['id']}"})
                        dev_action_names = resolve_action_names(dev_action_ids)
                        send_issue_resolved_email(
                            issue, remarks, resolver_name, "resolved",
                            action_names=dev_action_names, attachment_urls=dev_attach_urls,
                        )
                        try:
                            _cp = [f"Dev item marked as done by {resolver_name or dev_username}."]
                            if remarks:
                                _cp.append(f"\nResolution Notes:\n{remarks}")
                            if dev_action_names:
                                _cp.append(f"\nActions taken: {', '.join(dev_action_names)}")
                            supabase_req("POST", "/issue_comments", data={
                                "issue_id": issue["id"],
                                "username": dev_username,
                                "comment":  "\n".join(_cp),
                            }, extra_headers={"Prefer": "return=representation"})
                        except Exception as _exc:
                            current_app.logger.warning("dev_update_item: auto-comment failed: %s", _exc)
                    elif issue.get("is_duplicate"):
                        mapped = _dup_status_map.get(new_status)
                        if mapped:
                            supabase_req("PATCH", "/issues", data={"status": mapped}, params={"id": f"eq.{issue['id']}"})

                linked_ids = [iss["id"] for iss in linked]
                if linked_ids:
                    id_list = ",".join(linked_ids)
                    try:
                        side_linked = supabase_req("GET", "/issues", params={
                            "linked_issue_id": f"in.({id_list})",
                            "select":          "*",
                        })
                        for issue in (side_linked or []):
                            if issue.get("status") in ("resolved", "closed"):
                                continue
                            if becoming_done:
                                issue_patch = {
                                    "status":                     "resolved",
                                    "resolution_notes":           remarks or None,
                                    "resolved_by":                resolver_name or None,
                                    "resolved_at":                datetime.now(timezone.utc).isoformat(),
                                    "resolution_action_ids":      dev_action_ids or None,
                                    "resolution_attachment_urls": dev_attach_urls or None,
                                }
                                supabase_req("PATCH", "/issues", data=issue_patch, params={"id": f"eq.{issue['id']}"})
                                dev_action_names = resolve_action_names(dev_action_ids)
                                send_issue_resolved_email(
                                    issue, remarks, resolver_name, "resolved",
                                    action_names=dev_action_names, attachment_urls=dev_attach_urls,
                                )
                                try:
                                    _cp = [f"Dev item marked as done by {resolver_name or dev_username}."]
                                    if remarks:
                                        _cp.append(f"\nResolution Notes:\n{remarks}")
                                    if dev_action_names:
                                        _cp.append(f"\nActions taken: {', '.join(dev_action_names)}")
                                    supabase_req("POST", "/issue_comments", data={
                                        "issue_id": issue["id"],
                                        "username": dev_username,
                                        "comment":  "\n".join(_cp),
                                    }, extra_headers={"Prefer": "return=representation"})
                                except Exception as _exc:
                                    current_app.logger.warning("dev_update_item: side-link auto-comment failed: %s", _exc)
                            elif issue.get("is_duplicate"):
                                mapped = _dup_status_map.get(new_status)
                                if mapped:
                                    supabase_req("PATCH", "/issues", data={"status": mapped}, params={"id": f"eq.{issue['id']}"})
                    except Exception as exc:
                        current_app.logger.error("dev_update_item side-linked cascade failed: %s", exc)
        except Exception as exc:
            current_app.logger.error("dev_update_item issue cascade failed: %s", exc)

        # ── Epic auto-activate ───────────────────────────────────────────────
        # When an item under an epic starts moving (ongoing/coding/testing),
        # flip the epic from Planning to Active automatically.
        if new_status in ("ongoing", "coding", "testing"):
            epic_id = (rows[0] if rows else {}).get("epic_id")
            if epic_id is not None:
                try:
                    activated_epic = supabase_req("PATCH", "/epics", data={
                        "epic_status": "active",
                    }, params={
                        "epic_id":     f"eq.{epic_id}",
                        "epic_status": "eq.planning",
                    }, extra_headers={"Prefer": "return=representation"})
                    if activated_epic:
                        epic_name = activated_epic[0].get("epic_name") or f"Epic #{epic_id}"
                        supabase_req("POST", "/epic_comments", data={
                            "epic_id":  str(epic_id),
                            "username": dev_username,
                            "comment":  f'Work has started on a dev item — epic "{epic_name}" automatically marked as Active.',
                        })
                except Exception as exc:
                    current_app.logger.error("dev_update_item epic auto-activate failed: %s", exc)

        # ── Epic item-done notification ──────────────────────────────────────
        # Notify whoever originally reported the epic whenever a single item
        # underneath it is completed — independent of whether every item in
        # the epic is done yet (that's handled separately below).
        if becoming_done:
            item_epic_id = (rows[0] if rows else {}).get("epic_id")
            if item_epic_id is not None:
                try:
                    epic_rows = supabase_req("GET", "/epics", params={
                        "epic_id": f"eq.{item_epic_id}",
                        "select":  "epic_id,epic_name,reporter_name,reporter_email",
                    })
                    epic_row = epic_rows[0] if epic_rows else None
                    if epic_row and epic_row.get("reporter_email"):
                        send_epic_item_done_email(epic_row, rows[0], _display_name_for(dev_username))
                except Exception as exc:
                    current_app.logger.warning("dev_update_item: epic item-done notify failed: %s", exc)

        # ── Epic auto-resolve ─────────────────────────────────────────────────
        # When an item is marked done, check if every item in its epic is now
        # done.  If so, resolve the issue that was promoted to that epic.
        if becoming_done:
            epic_id = (rows[0] if rows else {}).get("epic_id")
            if epic_id is not None:
                try:
                    epic_items = supabase_req("GET", "/dev_items", params={
                        "epic_id": f"eq.{epic_id}",
                        "select":  "id,title,status",
                        "order":   "created_at.asc",
                    })
                    all_done = bool(epic_items) and all(
                        it.get("status") == "done" for it in epic_items
                    )
                    if all_done:
                        try:
                            updated_epic = supabase_req("PATCH", "/epics", data={
                                "epic_status": "done",
                            }, params={
                                "epic_id":     f"eq.{epic_id}",
                                "epic_status": "eq.active",
                            }, extra_headers={"Prefer": "return=representation"})
                            if updated_epic:
                                epic_name = updated_epic[0].get("epic_name") or f"Epic #{epic_id}"
                                supabase_req("POST", "/epic_comments", data={
                                    "epic_id":  str(epic_id),
                                    "username": dev_username,
                                    "comment":  f'All dev items completed — epic "{epic_name}" automatically marked as Done.',
                                })
                                _sync_system_wip_from_epics(updated_epic[0].get("system_ids"))
                        except Exception as exc:
                            current_app.logger.error("dev_update_item epic auto-done failed: %s", exc)

                        epic_issues = supabase_req("GET", "/issues", params={
                            "epic_id": f"eq.{epic_id}",
                            "select":  "*",
                        })
                        epic_resolver = dev_username
                        try:
                            dev_row = supabase_req("GET", "/users", params={
                                "username": f"eq.{dev_username}",
                                "select":   "first_name,last_name",
                            })
                            if dev_row:
                                u = dev_row[0]
                                epic_resolver = (
                                    f"{u.get('first_name') or ''} {u.get('last_name') or ''}".strip()
                                    or dev_username
                                )
                        except Exception:
                            pass
                        for issue in (epic_issues or []):
                            if issue.get("status") in ("resolved", "closed"):
                                continue
                            supabase_req("PATCH", "/issues", data={
                                "status":       "resolved",
                                "resolved_by":  epic_resolver or None,
                                "resolved_at":  datetime.now(timezone.utc).isoformat(),
                            }, params={"id": f"eq.{issue['id']}"})
                            send_issue_resolved_email(
                                issue, "", epic_resolver, "resolved",
                                dev_items=epic_items,
                            )
                            try:
                                supabase_req("POST", "/issue_comments", data={
                                    "issue_id": issue["id"],
                                    "username": dev_username,
                                    "comment":  (
                                        f"All items on the linked Developer Board Epic were completed. "
                                        f"Issue auto-resolved by {epic_resolver}."
                                    ),
                                }, extra_headers={"Prefer": "return=representation"})
                            except Exception:
                                pass
                except Exception as exc:
                    current_app.logger.error("dev_update_item epic auto-resolve failed: %s", exc)

    return jsonify(rows[0] if rows else {})


@developer_bp.post("/api/dev/items/<string:item_id>/scope-change")
def dev_scope_change(item_id):
    dev_username, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]

    data   = request.get_json(silent=True) or {}
    raw_sp = data.get("new_story_points")
    reason = (data.get("reason") or "").strip()

    if raw_sp is None or raw_sp == "":
        return jsonify({"error": "new_story_points is required"}), 400
    try:
        new_sp = float(raw_sp)
        if new_sp <= 0:
            raise ValueError
    except (TypeError, ValueError):
        return jsonify({"error": "Invalid story point value"}), 400
    if not reason:
        return jsonify({"error": "Reason for scope change is required"}), 400

    try:
        rows = supabase_req("GET", "/dev_items", params={"id": f"eq.{item_id}", "select": "story_points,title"})
        if not rows:
            return jsonify({"error": "Dev item not found"}), 404
        old_sp = rows[0].get("story_points")
    except Exception as exc:
        current_app.logger.error("dev_scope_change fetch failed: %s", exc)
        return jsonify({"error": "Failed to fetch dev item"}), 500

    try:
        supabase_req("PATCH", "/dev_items",
                     data={"story_points": new_sp, "updated_at": datetime.now(timezone.utc).isoformat()},
                     params={"id": f"eq.{item_id}"})
    except Exception as exc:
        current_app.logger.error("dev_scope_change patch failed: %s", exc)
        return jsonify({"error": "Failed to update story points"}), 500

    old_label = f"{old_sp} SP" if old_sp is not None else "none"
    log_msg   = f"Scope changed: {old_label} → {new_sp} SP\nReason: {reason}"
    try:
        supabase_req("POST", "/dev_activity_logs", data={
            "item_id":  item_id,
            "username": dev_username,
            "message":  log_msg,
        })
    except Exception as exc:
        current_app.logger.warning("dev_scope_change log failed: %s", exc)

    return jsonify({"success": True, "story_points": new_sp})


@developer_bp.delete("/api/dev/items/<string:item_id>")
def dev_delete_item(item_id):
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        supabase_req("DELETE", "/dev_items", params={"id": f"eq.{item_id}"})
        return jsonify({"success": True})
    except Exception as exc:
        current_app.logger.error("dev_delete_item failed: %s", exc)
        return jsonify({"error": "Failed to delete item"}), 500


@developer_bp.post("/api/dev/items/<string:item_id>/promote-discussion")
def dev_promote_item_to_discussion(item_id):
    dev_username, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/dev_items", params={"id": f"eq.{item_id}", "select": "*"})
    except Exception as exc:
        current_app.logger.error("dev_promote_item_to_discussion lookup failed: %s", exc)
        return jsonify({"error": "Failed to fetch item"}), 500
    if not rows:
        return jsonify({"error": "Item not found"}), 404
    item = rows[0]
    if item.get("discussion_id"):
        return jsonify({"error": "Already promoted to a discussion"}), 409

    body = request.get_json(silent=True) or {}
    title = (body.get("title") or "").strip() or item.get("title") or "Untitled"
    raw_participants = body.get("participants") or []
    participants = list(dict.fromkeys(p for p in raw_participants if p)) if isinstance(raw_participants, list) else []
    if item.get("assigned_to") and item["assigned_to"] not in participants:
        participants.append(item["assigned_to"])

    from services.discussions import add_discussion_comment
    try:
        new_discussion = supabase_req("POST", "/discussions", data={
            "title":              title,
            "description":        item.get("description"),
            "status":             "pending",
            "participants":       participants,
            "source_dev_item_id": item_id,
            "created_by":         dev_username,
        })
    except Exception as exc:
        current_app.logger.error("dev_promote_item_to_discussion create failed: %s", exc)
        return jsonify({"error": "Failed to create discussion"}), 500

    discussion = new_discussion[0] if new_discussion else {}
    discussion_id = discussion.get("id")
    if discussion_id:
        try:
            supabase_req("PATCH", "/dev_items", data={"discussion_id": discussion_id}, params={"id": f"eq.{item_id}"})
        except Exception as exc:
            current_app.logger.error("dev_promote_item_to_discussion link failed: %s", exc)
        try:
            item_ref = item.get("dev_item_code") or item_id[:8]
            add_discussion_comment(discussion_id, dev_username,
                                    f'Discussion created from dev item {item_ref}, promoted by {dev_username}.')
        except Exception as exc:
            current_app.logger.warning("dev_promote_item_to_discussion comment failed: %s", exc)

    return jsonify({"success": True, "discussion_id": discussion_id})


@developer_bp.post("/api/dev/items/<string:item_id>/promote-epic")
def dev_promote_item_to_epic(item_id):
    dev_username, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/dev_items", params={"id": f"eq.{item_id}", "select": "*"})
    except Exception as exc:
        current_app.logger.error("dev_promote_item_to_epic lookup failed: %s", exc)
        return jsonify({"error": "Failed to fetch item"}), 500
    if not rows:
        return jsonify({"error": "Item not found"}), 404
    item = rows[0]
    if item.get("epic_id"):
        return jsonify({"error": "Already linked to an epic"}), 409

    body = request.get_json(silent=True) or {}
    epic_name = (body.get("title") or "").strip() or item.get("title") or "Untitled"
    raw_participants = body.get("participants") or []
    participants = list(dict.fromkeys(p for p in raw_participants if p)) if isinstance(raw_participants, list) else []
    if item.get("assigned_to") and item["assigned_to"] not in participants:
        participants.append(item["assigned_to"])

    try:
        new_epic = supabase_req("POST", "/epics", data={
            "epic_name":        epic_name,
            "epic_description": item.get("description"),
            "epic_status":      "planning",
            "is_active":        True,
            "participants":     participants,
        })
    except Exception as exc:
        current_app.logger.error("dev_promote_item_to_epic create failed: %s", exc)
        return jsonify({"error": "Failed to create epic"}), 500

    epic    = new_epic[0] if new_epic else {}
    epic_id = epic.get("epic_id")
    if epic_id:
        try:
            supabase_req("PATCH", "/dev_items", data={"epic_id": epic_id}, params={"id": f"eq.{item_id}"})
        except Exception as exc:
            current_app.logger.error("dev_promote_item_to_epic link failed: %s", exc)
        try:
            item_ref = item.get("dev_item_code") or item_id[:8]
            supabase_req("POST", "/epic_comments", data={
                "epic_id":  str(epic_id),
                "username": dev_username,
                "comment":  f'Epic created from completed dev item {item_ref} ("{epic_name}"), by {dev_username}.',
            })
        except Exception as exc:
            current_app.logger.warning("dev_promote_item_to_epic comment failed: %s", exc)

    return jsonify({"success": True, "epic_id": epic_id, "epic_code": epic.get("epic_code")})


@developer_bp.get("/api/dev/items/archive")
def dev_get_archive():
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        weeks = min(max(int(request.args.get("weeks", 2)), 1), 52)
    except (ValueError, TypeError):
        weeks = 2
    cutoff = (datetime.now(timezone.utc) - timedelta(weeks=weeks)).date().isoformat()
    try:
        rows = supabase_req("GET", "/dev_items", params={
            "select":          "*",
            "status":          "eq.done",
            "actual_end_date": f"lt.{cutoff}",
            "order":           "actual_end_date.desc",
        })
        return jsonify(rows or [])
    except Exception as exc:
        current_app.logger.error("dev_get_archive failed: %s", exc)
        return jsonify({"error": "Failed to fetch archive"}), 500


@developer_bp.get("/api/dev/items/<string:item_id>/movement")
def dev_get_movement_logs(item_id):
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/dev_item_logs", params={
            "item_id": f"eq.{item_id}",
            "select":  "*",
            "order":   "created_at.asc",
        })
        return jsonify(rows or [])
    except Exception as exc:
        current_app.logger.error("dev_get_movement_logs failed: %s", exc)
        return jsonify([]), 200


@developer_bp.get("/api/dev/items/<string:item_id>/logs")
def dev_get_logs(item_id):
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/dev_activity_logs", params={
            "item_id": f"eq.{item_id}",
            "select":  "*",
            "order":   "created_at.asc",
        })
        return jsonify(rows)
    except Exception as exc:
        current_app.logger.error("dev_get_logs failed: %s", exc)
        return jsonify({"error": "Failed to fetch logs"}), 500


@developer_bp.post("/api/dev/items/<string:item_id>/logs")
def dev_add_log(item_id):
    username, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    data    = request.get_json(silent=True) or {}
    message = (data.get("message") or "").strip()
    if not message:
        return jsonify({"error": "Message is required"}), 400
    raw_hours = data.get("hours_spent")
    try:
        hours_spent = float(raw_hours) if raw_hours is not None and str(raw_hours).strip() != "" else None
        if hours_spent is not None and hours_spent < 0:
            hours_spent = None
    except (ValueError, TypeError):
        hours_spent = None
    attachment_urls = [u for u in (data.get("attachment_urls") or []) if u][:5]
    log_row = {"item_id": item_id, "username": username, "message": message}
    if hours_spent is not None:
        log_row["hours_spent"] = hours_spent
    if attachment_urls:
        log_row["attachment_urls"] = attachment_urls
    try:
        rows = supabase_req("POST", "/dev_activity_logs", data=log_row)
    except Exception as exc:
        current_app.logger.error("dev_add_log failed: %s", exc)
        return jsonify({"error": "Failed to add log"}), 500

    # Notify the assignee/creator by email + @mentions by email & Teams DM —
    # best-effort, never blocks the response
    try:
        item_rows = supabase_req("GET", "/dev_items", params={
            "id":     f"eq.{item_id}",
            "select": "id,title,dev_item_code,assigned_to,created_by",
        })
        item = item_rows[0] if item_rows else {}
        label = item.get("dev_item_code") or item.get("title") or item_id
        base  = (GATEWAY_BASE_URL or "").rstrip("/")
        url   = f"{base}/dev-items/{item_id}"

        notify_usernames = {u for u in (item.get("assigned_to"), item.get("created_by")) if u and u != username}
        if notify_usernames:
            recipient_rows = supabase_req("GET", "/users", params={
                "username": f"in.({','.join(notify_usernames)})",
                "select":   "username,display_name,first_name,last_name,email",
            }) or []
            for r in recipient_rows:
                if not r.get("email"):
                    continue
                role_label = "that's assigned to you" if r["username"] == item.get("assigned_to") else "that you created"
                name = r.get("display_name") or f"{r.get('first_name','')} {r.get('last_name','')}".strip() or r["username"]
                send_comment_notification_email(r["email"], name, role_label, "dev item", label, message, username, url)

        from services.mentions import notify_comment_mentions
        notify_comment_mentions(message, username, "dev_item", item_id, label, url)
    except Exception as exc:
        current_app.logger.warning("dev_add_log notification failed: %s", exc)

    return jsonify(rows[0] if rows else {}), 201


@developer_bp.get("/api/dev/items/<string:item_id>/issues")
def dev_get_item_issues(item_id):
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/issues", params={
            "dev_item_id": f"eq.{item_id}",
            "select":      "id,ticket_number,title,description,status,employee_name,company_name,is_duplicate,linked_issue_id,created_at",
            "order":       "created_at.asc",
        })
        return jsonify(rows or [])
    except Exception as exc:
        current_app.logger.error("dev_get_item_issues failed: %s", exc)
        return jsonify({"error": "Failed to fetch linked issues"}), 500


@developer_bp.get("/api/dev/systems")
def dev_get_systems():
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/systems", params={
            "select": "*",
            "order":  "sort_order.asc,name.asc",
        })
        return jsonify(rows)
    except Exception as exc:
        current_app.logger.error("dev_get_systems failed: %s", exc)
        return jsonify({"error": "Failed to fetch systems"}), 500


@developer_bp.post("/api/dev/systems")
def dev_create_system():
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    data       = request.get_json(silent=True) or {}
    is_wip     = bool(data.get("is_wip", False))
    is_task    = bool(data.get("is_task", False))
    is_windows = bool(data.get("is_windows_based", False))
    required = ["id", "name", "category"] if (is_wip or is_task or is_windows) else ["id", "name", "category", "primary_url", "primary_label"]
    missing  = [f for f in required if not str(data.get(f, "")).strip()]
    if missing:
        return jsonify({"error": f"Missing: {', '.join(missing)}"}), 400
    data["is_wip"]       = is_wip
    data["primary_url"]  = (data.get("primary_url") or "").strip() or None
    data["primary_label"] = (data.get("primary_label") or "").strip() or None
    if "sort_order" not in data:
        data["sort_order"] = 999
    if "is_visible" not in data:
        data["is_visible"] = True
    try:
        rows = supabase_req("POST", "/systems", data=data)
        _invalidate_sites_cache()
        return jsonify(rows[0] if rows else {}), 201
    except Exception as exc:
        current_app.logger.error("dev_create_system failed: %s", exc)
        return jsonify({"error": str(exc)}), 500


@developer_bp.patch("/api/dev/systems/<string:system_id>")
def dev_update_system(system_id):
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    data    = request.get_json(silent=True) or {}
    allowed = {"name", "category", "primary_url", "primary_label", "backup_url", "backup_label",
               "sort_order", "is_visible", "is_task", "tags", "git_link"}
    patch   = {k: v for k, v in data.items() if k in allowed}
    if not patch:
        return jsonify({"error": "No valid fields"}), 400
    try:
        supabase_req("PATCH", "/systems", data=patch, params={"id": f"eq.{system_id}"})
        _invalidate_sites_cache()
        return jsonify({"success": True})
    except Exception as exc:
        current_app.logger.error("dev_update_system failed: %s", exc)
        return jsonify({"error": str(exc)}), 500


@developer_bp.get("/api/dev/systems/<string:system_id>/ping")
def dev_ping_system(system_id):
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        result = ping_system_by_id(system_id)
    except SystemNotFoundError:
        return jsonify({"error": "System not found"}), 404
    except Exception:
        return jsonify({"error": "Failed to fetch system"}), 500
    return jsonify(result)


@developer_bp.get("/api/dev/members")
def dev_get_members():
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/users", params={
            "is_developer":  "eq.true",
            "is_management": "eq.false",
            "select":        "username,first_name,last_name,display_name,avatar_url,github_username,is_admin,is_developer,company,department,position",
        })
    except Exception as exc:
        current_app.logger.error("dev_get_members failed: %s", exc)
        return jsonify({"error": "Failed to fetch members"}), 500
    return jsonify(rows or [])


@developer_bp.get("/api/dev/users")
def dev_get_all_users():
    """Lightweight directory of every user (not just developers), for the
    epic Reporter/Assignee search-as-you-type fields — a reporter may be
    anyone in the org, not only someone on the dev team."""
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/users", params={
            "select": "username,first_name,last_name,display_name,email",
            "order":  "first_name.asc",
        })
    except Exception as exc:
        current_app.logger.error("dev_get_all_users failed: %s", exc)
        return jsonify({"error": "Failed to fetch users"}), 500
    return jsonify(rows or [])


@developer_bp.get("/api/dev/dev-performance")
def dev_dev_performance():
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        result = build_dev_performance_report()
    except Exception as exc:
        current_app.logger.error("dev_dev_performance failed: %s", exc)
        return jsonify({"error": "Failed to fetch developer performance data"}), 500
    return jsonify(result)


@developer_bp.get("/api/dev/github-profile/<login>")
def dev_github_profile(login):
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    profile = github_service.fetch_public_profile(login)
    if profile is None:
        return jsonify({"error": "GitHub user not found"}), 404
    return jsonify(profile)


# ── Epics ──────────────────────────────────────────────────────────────────────

@developer_bp.get("/api/dev/epics")
def dev_get_epics():
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/epics", params={
            "select": "*",
            "order":  "date_created.desc",
        })
        return jsonify(rows or [])
    except Exception as exc:
        current_app.logger.error("dev_get_epics failed: %s", exc)
        return jsonify({"error": "Failed to fetch epics"}), 500


@developer_bp.post("/api/dev/epics")
def dev_create_epic():
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    data = request.get_json(silent=True) or {}
    name = (data.get("epic_name") or "").strip()
    if not name:
        return jsonify({"error": "Epic name is required"}), 400
    raw_ids    = data.get("system_ids") or []
    system_ids = [s for s in raw_ids if s] if isinstance(raw_ids, list) else []
    raw_participants = data.get("participants") or []
    participants = list(dict.fromkeys(p for p in raw_participants if p)) if isinstance(raw_participants, list) else []
    # Every newly-created epic starts in the approval queue regardless of what
    # the client sends — the only way out of "for_approval" is the dedicated
    # approve/disapprove endpoints below, so this can't be bypassed by posting
    # a different epic_status at creation time.
    payload = {
        "epic_name":        name,
        "epic_description": (data.get("epic_description") or "").strip() or None,
        "system_ids":       system_ids or None,
        "participants":     participants,
        "epic_status":      "for_approval",
        "is_active":        bool(data.get("is_active", True)),
        "reporter_name":    (data.get("reporter_name") or "").strip() or None,
        "reporter_email":   (data.get("reporter_email") or "").strip() or None,
        "assignee_name":    (data.get("assignee_name") or "").strip() or None,
        "assignee_email":   (data.get("assignee_email") or "").strip() or None,
    }
    try:
        rows = supabase_req("POST", "/epics", data=payload)
    except Exception as exc:
        current_app.logger.error("dev_create_epic failed: %s", exc)
        return jsonify({"error": "Failed to create epic"}), 500

    if rows:
        try:
            from services.it_bot import notify_epic_approval_requested
            notify_epic_approval_requested(rows[0])
        except Exception as exc:
            current_app.logger.warning("dev_create_epic bot notify failed: %s", exc)
    return jsonify(rows[0] if rows else {}), 201


@developer_bp.route("/api/dev/epics/<string:epic_id>", methods=["PATCH"])
def dev_update_epic(epic_id):
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    data    = request.get_json(silent=True) or {}
    allowed = {"epic_name", "epic_description", "system_ids", "participants", "epic_status", "is_active",
               "reporter_name", "reporter_email", "assignee_name", "assignee_email"}
    patch   = {k: v for k, v in data.items() if k in allowed}
    if "system_ids" in patch:
        ids = [s for s in (patch["system_ids"] or []) if s]
        patch["system_ids"] = ids or None
    if "participants" in patch:
        raw = patch["participants"] or []
        patch["participants"] = list(dict.fromkeys(p for p in raw if p)) if isinstance(raw, list) else []
    if "epic_status" in patch:
        if patch["epic_status"] not in ("planning", "active", "on_hold", "done", "cancelled"):
            return jsonify({"error": "Invalid epic_status"}), 400
        # An epic awaiting approval can only leave that state through the
        # dedicated approve/disapprove endpoints — otherwise this free-form
        # PATCH would let anyone skip the approval gate entirely.
        try:
            current = supabase_req("GET", "/epics", params={"epic_id": f"eq.{epic_id}", "select": "epic_status"})
        except Exception as exc:
            current_app.logger.error("dev_update_epic status check failed: %s", exc)
            return jsonify({"error": "Failed to verify epic status"}), 500
        if current and current[0].get("epic_status") == "for_approval":
            return jsonify({"error": "This epic is awaiting approval — use Approve/Disapprove instead"}), 409
    if not patch:
        return jsonify({"error": "No valid fields to update"}), 400
    patch["date_modified"] = datetime.now(timezone.utc).isoformat()
    try:
        rows = supabase_req("PATCH", "/epics", data=patch, params={"epic_id": f"eq.{epic_id}"})
        if rows and patch.get("epic_status") == "done":
            _sync_system_wip_from_epics(rows[0].get("system_ids"))
        return jsonify(rows[0] if rows else {})
    except Exception as exc:
        current_app.logger.error("dev_update_epic failed: %s", exc)
        return jsonify({"error": "Failed to update epic"}), 500


def _decide_epic_approval(epic_id: str, admin_username: str, new_status: str, decision: str):
    """Shared approve/disapprove logic — admin/management only (enforced by
    the two routes below), remarks optional, one email + one bot ping either way."""
    try:
        rows = supabase_req("GET", "/epics", params={"epic_id": f"eq.{epic_id}", "select": "*"})
    except Exception as exc:
        current_app.logger.error("epic approval fetch failed: %s", exc)
        return jsonify({"error": "Failed to fetch epic"}), 500
    if not rows:
        return jsonify({"error": "Epic not found"}), 404

    epic = rows[0]
    if epic.get("epic_status") != "for_approval":
        return jsonify({"error": f"Epic is already {epic.get('epic_status')}"}), 409

    body    = request.get_json(silent=True) or {}
    remarks = (body.get("remarks") or "").strip() or None

    patch = {
        "epic_status":           new_status,
        "approval_remarks":      remarks,
        "approved_by":           admin_username,
        "approval_processed_at": datetime.now(timezone.utc).isoformat(),
        "date_modified":         datetime.now(timezone.utc).isoformat(),
    }
    try:
        updated = supabase_req("PATCH", "/epics", data=patch, params={"epic_id": f"eq.{epic_id}"})
    except Exception as exc:
        current_app.logger.error("epic approval decision failed: %s", exc)
        return jsonify({"error": "Failed to update epic"}), 500

    decided_by_name = _display_name_for(admin_username)
    merged = {**epic, **patch}

    try:
        send_epic_approval_decision_email(merged, decision, remarks, decided_by_name)
    except Exception as exc:
        current_app.logger.warning("epic approval email failed: %s", exc)
    try:
        from services.it_bot import notify_epic_approval_decided
        notify_epic_approval_decided(merged, decision, remarks, decided_by_name)
    except Exception as exc:
        current_app.logger.warning("epic approval bot notify failed: %s", exc)

    return jsonify(updated[0] if updated else merged)


@developer_bp.post("/api/dev/epics/<string:epic_id>/approve")
def dev_approve_epic(epic_id):
    admin_username, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]
    return _decide_epic_approval(epic_id, admin_username, "active", "approved")


@developer_bp.post("/api/dev/epics/<string:epic_id>/disapprove")
def dev_disapprove_epic(epic_id):
    admin_username, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]
    return _decide_epic_approval(epic_id, admin_username, "rejected", "rejected")


@developer_bp.post("/api/dev/epics/<string:epic_id>/acknowledge")
def dev_acknowledge_epic(epic_id):
    """Admin/management mark an epic as presented to them — sits alongside
    the approve/disapprove decision, not a replacement for it."""
    admin_username, err = _require_admin()
    if err:
        return jsonify(err[0]), err[1]

    try:
        rows = supabase_req("GET", "/epics", params={"epic_id": f"eq.{epic_id}", "select": "*"})
    except Exception as exc:
        current_app.logger.error("dev_acknowledge_epic fetch failed: %s", exc)
        return jsonify({"error": "Failed to fetch epic"}), 500
    if not rows:
        return jsonify({"error": "Epic not found"}), 404

    body         = request.get_json(silent=True) or {}
    acknowledged = bool(body.get("acknowledged"))
    patch = {
        "acknowledged":    acknowledged,
        "acknowledged_by": admin_username if acknowledged else None,
        "acknowledged_at": datetime.now(timezone.utc).isoformat() if acknowledged else None,
    }
    try:
        updated = supabase_req("PATCH", "/epics", data=patch, params={"epic_id": f"eq.{epic_id}"})
    except Exception as exc:
        current_app.logger.error("dev_acknowledge_epic update failed: %s", exc)
        return jsonify({"error": "Failed to update epic"}), 500

    try:
        supabase_req("POST", "/epic_comments", data={
            "epic_id":  epic_id,
            "username": admin_username,
            "comment":  "Acknowledged this epic." if acknowledged else "Removed epic acknowledgement.",
        })
    except Exception as exc:
        current_app.logger.warning("dev_acknowledge_epic history comment failed: %s", exc)

    return jsonify(updated[0] if updated else {**rows[0], **patch})


@developer_bp.delete("/api/dev/epics/<string:epic_id>")
def dev_delete_epic(epic_id):
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        # Unlink any dev items pointing to this epic first
        supabase_req("PATCH", "/dev_items", data={"epic_id": None},
                     params={"epic_id": f"eq.{epic_id}"})
        supabase_req("DELETE", "/epics", params={"epic_id": f"eq.{epic_id}"})
        return jsonify({"success": True})
    except Exception as exc:
        current_app.logger.error("dev_delete_epic failed: %s", exc)
        return jsonify({"error": "Failed to delete epic"}), 500


@developer_bp.get("/api/dev/epics/<string:epic_id>/items")
def dev_get_epic_items(epic_id):
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/dev_items", params={
            "epic_id": f"eq.{epic_id}",
            "select":  "*",
            "order":   "created_at.asc",
        })
        return jsonify(rows or [])
    except Exception as exc:
        current_app.logger.error("dev_get_epic_items failed: %s", exc)
        return jsonify({"error": "Failed to fetch epic items"}), 500


# ── Epic comments ────────────────────────────────────────────────────────────

@developer_bp.get("/api/dev/epics/<string:epic_id>/comments")
def dev_get_epic_comments(epic_id):
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        entries = build_epic_comment_feed(epic_id)
        return jsonify(entries)
    except Exception as exc:
        current_app.logger.error("dev_get_epic_comments failed: %s", exc)
        return jsonify({"error": "Failed to fetch comments"}), 500


@developer_bp.post("/api/dev/epics/<string:epic_id>/comments")
def dev_add_epic_comment(epic_id):
    user, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    data    = request.get_json(silent=True) or {}
    comment = (data.get("comment") or "").strip()
    if not comment:
        return jsonify({"error": "Comment cannot be empty"}), 400
    username = user or "unknown"
    attachment_urls = [u for u in (data.get("attachment_urls") or []) if u][:5]
    row = {
        "epic_id":  epic_id,
        "username": username,
        "comment":  comment,
    }
    if attachment_urls:
        row["attachment_urls"] = attachment_urls
    try:
        rows = supabase_req("POST", "/epic_comments", data=row)
        saved = rows[0] if rows else {}

        # Notify assignee / reporter / participants by email + @mentions by
        # email & Teams DM — best-effort, never blocks the response
        try:
            epic_rows = supabase_req("GET", "/epics", params={
                "epic_id": f"eq.{epic_id}",
                "select":  "epic_name,assignee_name,assignee_email,reporter_name,reporter_email,participants",
            })
            epic  = epic_rows[0] if epic_rows else {}
            label = epic.get("epic_name") or epic_id
            base  = (GATEWAY_BASE_URL or "").rstrip("/")
            url   = f"{base}/epics/{epic_id}"

            sent_emails = set()
            for email, name, role_label in (
                (epic.get("assignee_email"), epic.get("assignee_name"), "that's assigned to you"),
                (epic.get("reporter_email"), epic.get("reporter_name"), "that you reported"),
            ):
                if email and email not in sent_emails:
                    send_comment_notification_email(email, name or email, role_label, "epic", label, comment, username, url)
                    sent_emails.add(email)

            participants = [p for p in (epic.get("participants") or []) if p and p != username]
            if participants:
                p_rows = supabase_req("GET", "/users", params={
                    "username": f"in.({','.join(participants)})",
                    "select":   "username,display_name,first_name,last_name,email",
                }) or []
                for r in p_rows:
                    if not r.get("email") or r["email"] in sent_emails:
                        continue
                    name = r.get("display_name") or f"{r.get('first_name','')} {r.get('last_name','')}".strip() or r["username"]
                    send_comment_notification_email(r["email"], name, "that you're a participant on", "epic", label, comment, username, url)
                    sent_emails.add(r["email"])

            from services.mentions import notify_comment_mentions
            notify_comment_mentions(comment, username, "epic", epic_id, label, url)
        except Exception as mention_exc:
            current_app.logger.warning("Epic comment notification failed: %s", mention_exc)

        return jsonify(saved), 201
    except Exception as exc:
        current_app.logger.error("dev_add_epic_comment failed: %s", exc)
        return jsonify({"error": "Failed to post comment"}), 500


@developer_bp.delete("/api/dev/epics/<string:epic_id>/comments/<string:comment_id>")
def dev_delete_epic_comment(epic_id, comment_id):
    user, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    username = user or ""
    try:
        rows = supabase_req("GET", "/epic_comments", params={"id": f"eq.{comment_id}", "select": "username"})
        if not rows:
            return jsonify({"error": "Not found"}), 404
        user_info = supabase_req("GET", "/users", params={"username": f"eq.{username}", "select": "is_admin"})
        is_admin = bool(user_info and user_info[0].get("is_admin"))
        if rows[0].get("username") != username and not is_admin:
            return jsonify({"error": "Not allowed"}), 403
        supabase_req("DELETE", "/epic_comments", params={"id": f"eq.{comment_id}"})
        return jsonify({"success": True})
    except Exception as exc:
        current_app.logger.error("dev_delete_epic_comment failed: %s", exc)
        return jsonify({"error": "Failed to delete comment"}), 500


# ── Item types ───────────────────────────────────────────────────────────────

@developer_bp.get("/api/dev/item-types")
def dev_get_item_types():
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        rows = supabase_req("GET", "/dev_item_types", params={
            "select": "*",
            "order":  "sort_order.asc,created_at.asc",
        })
        return jsonify(rows or [])
    except Exception as exc:
        current_app.logger.error("dev_get_item_types failed: %s", exc)
        return jsonify({"error": "Failed to fetch item types"}), 500


@developer_bp.post("/api/dev/item-types")
def dev_create_item_type():
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "").strip()
    if not name:
        return jsonify({"error": "Name is required"}), 400
    raw_color = (data.get("color") or "").strip()
    payload = {
        "name":        name,
        "sort_order":  int(data.get("sort_order") or 0),
        "is_active":   bool(data.get("is_active", True)),
        "is_freeform": bool(data.get("is_freeform", False)),
        "color":       raw_color if (raw_color.startswith("#") and len(raw_color) in (4, 7)) else None,
    }
    try:
        rows = supabase_req("POST", "/dev_item_types", data=payload)
        return jsonify(rows[0] if rows else {}), 201
    except Exception as exc:
        current_app.logger.error("dev_create_item_type failed: %s", exc)
        return jsonify({"error": "Failed to create item type"}), 500


@developer_bp.patch("/api/dev/item-types/<string:type_id>")
def dev_update_item_type(type_id):
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    data    = request.get_json(silent=True) or {}
    allowed = {"name", "sort_order", "is_active", "is_freeform", "color"}
    patch   = {k: v for k, v in data.items() if k in allowed}
    if "name" in patch:
        patch["name"] = (patch["name"] or "").strip()
        if not patch["name"]:
            return jsonify({"error": "Name cannot be empty"}), 400
    if "color" in patch:
        c = (patch["color"] or "").strip()
        patch["color"] = c if (c.startswith("#") and len(c) in (4, 7)) else None
    if not patch:
        return jsonify({"error": "No valid fields"}), 400
    try:
        rows = supabase_req("PATCH", "/dev_item_types", data=patch, params={"id": f"eq.{type_id}"})
        return jsonify(rows[0] if rows else {})
    except Exception as exc:
        current_app.logger.error("dev_update_item_type failed: %s", exc)
        return jsonify({"error": "Failed to update item type"}), 500


@developer_bp.delete("/api/dev/item-types/<string:type_id>")
def dev_delete_item_type(type_id):
    _, err = _require_developer()
    if err:
        return jsonify(err[0]), err[1]
    try:
        supabase_req("DELETE", "/dev_item_types", params={"id": f"eq.{type_id}"})
        return jsonify({"success": True})
    except Exception as exc:
        current_app.logger.error("dev_delete_item_type failed: %s", exc)
        return jsonify({"error": "Failed to delete item type"}), 500
