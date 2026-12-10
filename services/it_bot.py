import logging
import requests
from config import IT_BOT_URL, IT_BOT_API_KEY

logger = logging.getLogger(__name__)


def _headers() -> dict:
    return {
        "Content-Type": "application/json",
        "x-api-key": IT_BOT_API_KEY,
    }


def _ready() -> bool:
    return bool(IT_BOT_URL and IT_BOT_API_KEY)


def notify_ticket_created(ticket: dict) -> None:
    """POST ticket.created event to the IT bot. Fire-and-forget — never raises."""
    if not _ready():
        return
    try:
        requests.post(
            f"{IT_BOT_URL.rstrip('/')}/api/notify/ticket-created",
            headers=_headers(),
            json={"event": "ticket.created", "ticket": ticket},
            timeout=5,
        )
    except Exception as exc:
        logger.warning("IT bot notify_ticket_created failed: %s", exc)


def notify_ticket_updated(ticket: dict, changes: dict) -> None:
    """POST ticket.updated event to the IT bot. Fire-and-forget — never raises."""
    if not _ready() or not changes:
        return
    try:
        requests.post(
            f"{IT_BOT_URL.rstrip('/')}/api/notify/ticket-updated",
            headers=_headers(),
            json={"event": "ticket.updated", "ticket": ticket, "changes": changes},
            timeout=5,
        )
    except Exception as exc:
        logger.warning("IT bot notify_ticket_updated failed: %s", exc)


def notify_issue_promoted_to_dev(ticket: dict, dev_item: dict) -> None:
    """POST issue.promoted_to_dev event to the IT bot. Fire-and-forget — never raises."""
    if not _ready():
        return
    try:
        requests.post(
            f"{IT_BOT_URL.rstrip('/')}/api/notify/ticket-updated",
            headers=_headers(),
            json={
                "event":  "ticket.updated",
                "ticket": ticket,
                "changes": {
                    "dev_item_id": {
                        "from": None,
                        "to":   dev_item.get("id"),
                    },
                    "promoted_to_dev": {
                        "from": None,
                        "to":   dev_item.get("dev_item_code") or dev_item.get("title"),
                    },
                    **({"assigned_to": {"from": None, "to": ticket.get("assigned_to")}}
                       if ticket.get("assigned_to") else {}),
                },
            },
            timeout=5,
        )
    except Exception as exc:
        logger.warning("IT bot notify_issue_promoted_to_dev failed: %s", exc)


def notify_issue_promoted_to_task(ticket: dict, task: dict) -> None:
    """POST issue.promoted_to_task event to the IT bot. Fire-and-forget — never raises."""
    if not _ready():
        return
    try:
        requests.post(
            f"{IT_BOT_URL.rstrip('/')}/api/notify/ticket-updated",
            headers=_headers(),
            json={
                "event":  "ticket.updated",
                "ticket": ticket,
                "changes": {
                    "task_id": {
                        "from": None,
                        "to":   task.get("id"),
                    },
                    "promoted_to_task": {
                        "from": None,
                        "to":   task.get("task_name"),
                    },
                    **({"assigned_to": {"from": None, "to": ticket.get("assigned_to")}}
                       if ticket.get("assigned_to") else {}),
                },
            },
            timeout=5,
        )
    except Exception as exc:
        logger.warning("IT bot notify_issue_promoted_to_task failed: %s", exc)


def notify_issue_promoted_to_epic(ticket: dict, epic: dict) -> None:
    """POST issue.promoted_to_epic event to the IT bot. Fire-and-forget — never raises."""
    if not _ready():
        return
    try:
        requests.post(
            f"{IT_BOT_URL.rstrip('/')}/api/notify/ticket-updated",
            headers=_headers(),
            json={
                "event":  "ticket.updated",
                "ticket": ticket,
                "changes": {
                    "epic_id": {
                        "from": None,
                        "to":   epic.get("epic_id"),
                    },
                    "promoted_to_epic": {
                        "from": None,
                        "to":   epic.get("epic_name"),
                    },
                },
            },
            timeout=5,
        )
    except Exception as exc:
        logger.warning("IT bot notify_issue_promoted_to_epic failed: %s", exc)


def notify_mention(
    mentioned_username: str,
    by_username: str,
    entity_type: str,
    entity_id: str,
    entity_label: str,
    comment_excerpt: str,
    url: str | None = None,
    by_display_name: str | None = None,
) -> None:
    """POST mention.created event to the IT bot. Fire-and-forget — never raises."""
    if not _ready() or not mentioned_username or mentioned_username == by_username:
        return
    try:
        requests.post(
            f"{IT_BOT_URL.rstrip('/')}/api/notify/mention",
            headers=_headers(),
            json={
                "event":               "mention.created",
                "mentioned_username":  mentioned_username,
                "by_username":         by_username,
                "by_display_name":     by_display_name,
                "entity_type":         entity_type,
                "entity_id":           entity_id,
                "entity_label":        entity_label,
                "comment_excerpt":     comment_excerpt,
                "url":                 url,
            },
            timeout=5,
        )
    except Exception as exc:
        logger.warning("IT bot notify_mention failed: %s", exc)


def notify_assignment(
    assigned_username: str,
    assigned_by: str,
    entity_type: str,
    entity_id: str,
    entity_label: str,
    title: str,
    url: str | None = None,
    assigned_by_display_name: str | None = None,
) -> None:
    """POST assignment.created event to the IT bot. Fire-and-forget — never raises."""
    if not _ready() or not assigned_username or assigned_username == assigned_by:
        return
    try:
        requests.post(
            f"{IT_BOT_URL.rstrip('/')}/api/notify/assignment",
            headers=_headers(),
            json={
                "event":                     "assignment.created",
                "assigned_username":         assigned_username,
                "assigned_by":               assigned_by,
                "assigned_by_display_name":  assigned_by_display_name,
                "entity_type":               entity_type,
                "entity_id":                 entity_id,
                "entity_label":              entity_label,
                "title":                     title,
                "url":                       url,
            },
            timeout=5,
        )
    except Exception as exc:
        logger.warning("IT bot notify_assignment failed: %s", exc)


def notify_outage_detected(outage: dict, issue_count: int = 2) -> None:
    """POST outage.detected event to the IT bot. Fire-and-forget — never raises."""
    if not _ready():
        return
    try:
        requests.post(
            f"{IT_BOT_URL.rstrip('/')}/api/notify/outage-detected",
            headers=_headers(),
            json={"event": "outage.detected", "outage": outage, "issue_count": issue_count},
            timeout=5,
        )
    except Exception as exc:
        logger.warning("IT bot notify_outage_detected failed: %s", exc)


def notify_epic_approval_requested(epic: dict) -> None:
    """POST epic-approvals.requested event to the IT bot — lets admins/management
    subscribed to the 'epic-approvals' code get pinged that a new epic is
    waiting on their decision. Fire-and-forget — never raises."""
    if not _ready():
        return
    try:
        requests.post(
            f"{IT_BOT_URL.rstrip('/')}/api/notify/epic-approvals",
            headers=_headers(),
            json={"event": "epic-approvals.requested", "epic": epic},
            timeout=5,
        )
    except Exception as exc:
        logger.warning("IT bot notify_epic_approval_requested failed: %s", exc)


def notify_epic_approval_decided(epic: dict, decision: str, remarks: str | None, decided_by: str) -> None:
    """POST epic-approvals.decided event to the IT bot. Fire-and-forget — never raises."""
    if not _ready():
        return
    try:
        requests.post(
            f"{IT_BOT_URL.rstrip('/')}/api/notify/epic-approvals",
            headers=_headers(),
            json={
                "event":      "epic-approvals.decided",
                "epic":       epic,
                "decision":   decision,
                "remarks":    remarks,
                "decided_by": decided_by,
            },
            timeout=5,
        )
    except Exception as exc:
        logger.warning("IT bot notify_epic_approval_decided failed: %s", exc)


def build_changes(before: dict, patch: dict) -> dict:
    """Return a TicketChanges dict comparing before-state to patch fields."""
    changes = {}
    for field, new_val in patch.items():
        old_val = before.get(field)
        if old_val != new_val:
            changes[field] = {
                "from": str(old_val) if old_val is not None else None,
                "to":   str(new_val) if new_val is not None else None,
            }
    return changes
