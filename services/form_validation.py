import re

# Public-facing forms (IT Helpdesk, General Helpdesk) accept arbitrary user
# input, which then flows into the database, admin UI, and raw HTML emails —
# these helpers are the one place that input gets capped and scrubbed before
# any of that.

EMAIL_RE = re.compile(r'^[^\s@]+@[^\s@]+\.[^\s@]+$')
PHONE_RE = re.compile(r'^[0-9+\-().\s]{7,20}$')
_CONTROL_CHARS = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]')

MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024  # 10 MB per file, matches the forms' stated limit
ALLOWED_ATTACHMENT_EXTENSIONS = {
    'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp',
    'pdf', 'doc', 'docx', 'txt',
}


def clean_line(value: str, max_len: int) -> str:
    """Single-line field (name, email, phone, category, …): strip, drop
    control characters (incl. CR/LF — these end up as raw email headers, so a
    stray newline is a header-injection vector, not just a display glitch),
    cap length."""
    value = _CONTROL_CHARS.sub('', str(value or '')).strip()
    return value[:max_len]


def clean_multiline(value: str, max_len: int) -> str:
    """Description-style field: same scrubbing as clean_line but newlines/tabs
    are kept since they're meaningful here."""
    value = str(value or '').replace('\r\n', '\n')
    value = _CONTROL_CHARS.sub('', value).strip()
    return value[:max_len]


def is_valid_email(value: str) -> bool:
    return bool(value) and bool(EMAIL_RE.match(value))


def is_valid_phone(value: str) -> bool:
    return bool(value) and bool(PHONE_RE.match(value))


def validate_attachment(filename: str, data: bytes) -> str | None:
    """Returns an error message if the file should be rejected, else None."""
    if len(data) > MAX_ATTACHMENT_BYTES:
        return f'"{filename}" is larger than 10 MB.'
    ext = filename.rsplit('.', 1)[-1].lower() if '.' in filename else ''
    if ext not in ALLOWED_ATTACHMENT_EXTENSIONS:
        return f'"{filename}" is not an allowed file type.'
    return None
