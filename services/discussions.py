from services.supabase import supabase_req


def add_discussion_comment(discussion_id: str, username: str | None, comment: str) -> None:
    """Posts a comment to a discussion — used both for user-written comments
    and system-generated ones logging every schedule/cancel/postpone/promote
    movement (every action on a discussion gets logged this way)."""
    supabase_req("POST", "/discussion_comments", data={
        "discussion_id": str(discussion_id),
        "username":      username,
        "comment":       comment,
    })


def build_discussion_comment_feed(discussion_id: str) -> list[dict]:
    """A discussion's comment feed is just its own comments (unlike epics,
    which also merge in child dev-item logs — a discussion has no children
    until it's promoted)."""
    comments = supabase_req("GET", "/discussion_comments", params={
        "discussion_id": f"eq.{discussion_id}",
        "select":        "*",
        "order":         "created_at.asc",
    }) or []
    for c in comments:
        c["kind"] = "comment"
    return comments
