import os
import re
import smtplib
import logging
import requests
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.mime.base import MIMEBase
from email import encoders
from urllib.parse import quote as _url_quote, urlparse, unquote

from config import EMAIL_CONFIG, APPROVER_EMAIL, GATEWAY_BASE_URL

logger = logging.getLogger(__name__)

_IMG_TAG_RE  = re.compile(r"<img\b[^>]*>", re.IGNORECASE)
_IMG_ATTR_RE = re.compile(r'(\w+)\s*=\s*"([^"]*)"')


def _he(s) -> str:
    return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


_TAG_RE = re.compile(r"<[^>]+>")


def _field_preview(raw, max_len: int = 80) -> str:
    """Plain-text, tag-stripped preview of a stored comment/description
    field, for title-fallback contexts that can't render an embedded image —
    strips any <img> (or other) tag entirely instead of truncating mid-tag."""
    text = _TAG_RE.sub("", str(raw or "")).strip()
    text = re.sub(r"\s+", " ", text)
    return text[:max_len] + "…" if len(text) > max_len else text


def _render_field_html(raw) -> str:
    """Escape a stored comment/description field for safe inclusion in an
    email body, while preserving literal <img> tags the comment editor
    inserts on paste/attach (see static/comment-editor.js) as real inline
    images instead of stripping or escaping them down to visible tag text."""
    raw = str(raw or "")
    if not raw:
        return ""

    out = []
    pos = 0
    for m in _IMG_TAG_RE.finditer(raw):
        out.append(_he(raw[pos:m.start()]))
        attrs = dict(_IMG_ATTR_RE.findall(m.group(0)))
        src = attrs.get("src", "")
        if src.startswith("http://") or src.startswith("https://"):
            try:
                w = min(int(attrs.get("width", "0")), 2000)
            except ValueError:
                w = 0
            try:
                h = min(int(attrs.get("height", "0")), 2000)
            except ValueError:
                h = 0
            dims = (f' width="{w}"' if w > 0 else "") + (f' height="{h}"' if h > 0 else "")
            out.append(
                f'<img src="{_he(src)}" alt="{_he(attrs.get("alt", "image"))}"{dims} '
                f'style="max-width:100%;height:auto;border-radius:6px;border:1px solid #e2e8f0;'
                f'margin:6px 0;display:block;">'
            )
        else:
            out.append(_he(m.group(0)))
        pos = m.end()
    out.append(_he(raw[pos:]))
    return "".join(out).replace("\n", "<br>")


def _smtp_send(msg, to_addrs: list) -> bool:
    if not EMAIL_CONFIG["smtp_user"] or not EMAIL_CONFIG["smtp_password"]:
        logger.warning("SMTP credentials not configured — skipping send")
        return False
    try:
        with smtplib.SMTP(EMAIL_CONFIG["smtp_host"], EMAIL_CONFIG["smtp_port"]) as server:
            server.ehlo()
            server.starttls()
            server.login(EMAIL_CONFIG["smtp_user"], EMAIL_CONFIG["smtp_password"])
            server.sendmail(msg["From"], to_addrs, msg.as_string())
        return True
    except Exception as exc:
        logger.error("SMTP send error: %s", exc)
        return False


def _attach_remote_files(msg, urls: list | None, max_count: int = 5, max_bytes: int = 10 * 1024 * 1024) -> int:
    """Downloads each already-uploaded attachment URL (Supabase Storage) and
    attaches it to the email as a real file — not just a linked thumbnail.
    Best-effort: a failed or oversized download is skipped rather than
    blocking the send. Returns how many files were actually attached."""
    attached = 0
    for url in (urls or [])[:max_count]:
        if not url:
            continue
        try:
            resp = requests.get(url, timeout=15)
            resp.raise_for_status()
            data = resp.content
            if len(data) > max_bytes:
                logger.warning("Skipping oversized attachment (%d bytes): %s", len(data), url)
                continue
            filename = unquote(os.path.basename(urlparse(url).path)) or "attachment"
            filename = re.sub(r"^\d+_", "", filename)
            part = MIMEBase("application", "octet-stream")
            part.set_payload(data)
            encoders.encode_base64(part)
            part.add_header("Content-Disposition", f'attachment; filename="{filename}"')
            msg.attach(part)
            attached += 1
        except Exception as exc:
            logger.warning("Failed to attach %s: %s", url, exc)
    return attached


def send_report_email(form_data: dict, screenshots: list, ticket_number: str | None = None, issue_id: str | None = None) -> bool:
    if not EMAIL_CONFIG["smtp_user"] or not EMAIL_CONFIG["smtp_password"]:
        logger.warning("Email credentials not set — skipping send")
        return False

    developer_email = EMAIL_CONFIG["developer_email"]
    if not developer_email:
        logger.warning("DEVELOPER_EMAIL not set — skipping send")
        return False

    from_addr = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    ticket_ref = f"{ticket_number} — " if ticket_number else ""
    subject   = f"[RGMC Problem Report] {ticket_ref}{form_data.get('site_name', 'Unknown System')}"
    description_html = form_data.get("description", "").replace("\n", "<br>")

    html_body = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:0 auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.1);">
    <div style="background:linear-gradient(135deg,#1e293b 0%,#0f172a 100%);padding:24px;color:#fff;">
      <h2 style="margin:0;font-size:20px;">Problem Report</h2>
      <p style="margin:4px 0 0;opacity:.7;font-size:14px;">{form_data.get('site_name','')}</p>
    </div>
    <div style="padding:24px;">
      <table style="width:100%;border-collapse:collapse;margin-bottom:24px;">
        {f'''<tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:160px;border-bottom:1px solid #e2e8f0;">TICKET NUMBER</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-family:monospace;font-weight:700;">{ticket_number}</td>
        </tr>''' if ticket_number else ''}
        <tr style="background:#f1f5f9;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:160px;border-bottom:1px solid #e2e8f0;">EMPLOYEE NAME</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{form_data.get('employee_name','')}</td>
        </tr>
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">COMPANY</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{form_data.get('company_name','')}</td>
        </tr>
        <tr style="background:#f1f5f9;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">VIBER NUMBER</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{form_data.get('viber_number','')}</td>
        </tr>
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">EMAIL</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{form_data.get('email','')}</td>
        </tr>
        {f'''<tr style="background:#f1f5f9;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">DEPARTMENT</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{form_data.get('department','')}</td>
        </tr>''' if form_data.get('department') else ''}
        <tr style="background:#f1f5f9;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">SYSTEM</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{form_data.get('site_name','')}</td>
        </tr>
        {f'''<tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#dc2626;">ERROR CODE</td>
          <td style="padding:10px 14px;font-weight:600;color:#dc2626;">{form_data.get("error_code","")}</td>
        </tr>''' if form_data.get('error_code') else ''}
      </table>
      {f'''<h3 style="margin:0 0 10px;font-size:15px;color:#1e293b;">User Input / Payload</h3>
      <div style="background:#f1f5f9;border-left:4px solid #64748b;padding:14px 16px;border-radius:0 6px 6px 0;font-size:13px;line-height:1.6;font-family:monospace;white-space:pre-wrap;word-break:break-all;margin-bottom:20px;">{form_data.get("user_payload","").replace("&","&amp;").replace("<","&lt;").replace(">","&gt;")}</div>''' if form_data.get('user_payload') else ''}
      <h3 style="margin:0 0 10px;font-size:15px;color:#1e293b;">Problem Description</h3>
      <div style="background:#f8fafc;border-left:4px solid #2563eb;padding:14px 16px;border-radius:0 6px 6px 0;font-size:14px;line-height:1.6;">{description_html}</div>
      {'<p style="margin-top:16px;color:#64748b;font-size:13px;">&#128206; ' + str(len(screenshots)) + ' screenshot(s) attached.</p>' if screenshots else ''}
      {_ticket_btn_html(issue_id)}
    </div>
    <div style="background:#f1f5f9;padding:12px 24px;font-size:12px;color:#94a3b8;">Sent via RGMC System Gateway</div>
  </div>
</body>
</html>"""

    msg = MIMEMultipart("mixed")
    msg["Subject"]  = subject
    msg["From"]     = from_addr
    msg["To"]       = developer_email
    msg["Reply-To"] = form_data.get("email", from_addr)
    msg.attach(MIMEText(html_body, "html"))

    for screenshot in screenshots:
        part = MIMEBase("application", "octet-stream")
        part.set_payload(screenshot["data"])
        encoders.encode_base64(part)
        part.add_header("Content-Disposition", f'attachment; filename="{screenshot["filename"]}"')
        msg.attach(part)

    try:
        with smtplib.SMTP(EMAIL_CONFIG["smtp_host"], EMAIL_CONFIG["smtp_port"]) as server:
            server.ehlo()
            server.starttls()
            server.login(EMAIL_CONFIG["smtp_user"], EMAIL_CONFIG["smtp_password"])
            server.sendmail(from_addr, [developer_email], msg.as_string())
        logger.info("Report email sent: %s", subject)
        return True
    except Exception as exc:
        logger.error("Email send failed: %s", exc)
        return False


def send_approval_request_email(record: dict, base_url: str, is_additional: bool = False) -> bool:
    if not APPROVER_EMAIL:
        logger.warning("APPROVER_EMAIL not set — skipping approval email")
        return False

    from_addr    = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    full_name    = _full_name(record)
    token        = record.get("approval_token", "")
    approve_url  = f"{base_url}/access/approve/{token}"
    reject_url   = f"{base_url}/access/reject/{token}"
    systems_html = "".join(
        f'<li style="margin:5px 0;font-size:14px;color:#374151;">{s}</li>'
        for s in (record.get("systems") or [])
    )

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:620px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #C4972A;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">{'Additional Access Request' if is_additional else 'Access Request'}</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">RGMC Gateway &mdash; Action Required</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 22px;font-size:15px;color:#374151;">{'An existing user is requesting access to additional systems.' if is_additional else 'A new access request has been submitted and requires your approval.'}</p>
      <table style="width:100%;border-collapse:collapse;margin-bottom:24px;border-radius:8px;overflow:hidden;">
        <tr style="background:#f8fafc;">
          <td style="padding:11px 16px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;width:130px;border-bottom:1px solid #e2e8f0;">Full Name</td>
          <td style="padding:11px 16px;font-size:14px;color:#1e293b;border-bottom:1px solid #e2e8f0;font-weight:600;">{full_name}</td>
        </tr>
        <tr>
          <td style="padding:11px 16px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;border-bottom:1px solid #e2e8f0;">Company</td>
          <td style="padding:11px 16px;font-size:14px;color:#1e293b;border-bottom:1px solid #e2e8f0;">{record.get('company','')}</td>
        </tr>
        <tr style="background:#f8fafc;">
          <td style="padding:11px 16px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;border-bottom:1px solid #e2e8f0;">Department</td>
          <td style="padding:11px 16px;font-size:14px;color:#1e293b;border-bottom:1px solid #e2e8f0;">{record.get('department','')}</td>
        </tr>
        <tr>
          <td style="padding:11px 16px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;border-bottom:1px solid #e2e8f0;">Position</td>
          <td style="padding:11px 16px;font-size:14px;color:#1e293b;border-bottom:1px solid #e2e8f0;">{record.get('position','')}</td>
        </tr>
        <tr style="background:#f8fafc;">
          <td style="padding:11px 16px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Email</td>
          <td style="padding:11px 16px;font-size:14px;color:#1e293b;">{record.get('email','')}</td>
        </tr>
      </table>
      <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Systems Requested</p>
      <ul style="margin:0 0 32px;padding:0 0 0 18px;line-height:1.9;">{systems_html}</ul>
      <table style="border-collapse:collapse;">
        <tr>
          <td style="padding-right:14px;">
            <a href="{approve_url}" style="display:inline-block;padding:14px 36px;background:#15803d;color:#fff;text-decoration:none;border-radius:7px;font-size:15px;font-weight:700;letter-spacing:.02em;">&#10003;&nbsp; Approve</a>
          </td>
          <td>
            <a href="{reject_url}" style="display:inline-block;padding:14px 36px;background:#dc2626;color:#fff;text-decoration:none;border-radius:7px;font-size:15px;font-weight:700;letter-spacing:.02em;">&#10007;&nbsp; Reject</a>
          </td>
        </tr>
      </table>
      <p style="margin:22px 0 0;font-size:12px;color:#94a3b8;line-height:1.8;">
        Clicking a button above will immediately process this request.<br>
        If buttons don't work, copy the URL into your browser:<br>
        <span style="color:#64748b;">Approve:</span> {approve_url}<br>
        <span style="color:#64748b;">Reject:</span> {reject_url}
      </p>
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">Sent via RGMC System Gateway</div>
  </div>
</body>
</html>"""

    msg = MIMEMultipart("alternative")
    label           = "Additional Access Request" if is_additional else "Access Request"
    msg["Subject"]  = f"[{label}] {full_name} — RGMC Gateway"
    msg["From"]     = from_addr
    msg["To"]       = APPROVER_EMAIL
    msg["Reply-To"] = record.get("email", from_addr)
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [APPROVER_EMAIL])


def send_access_granted_email(record: dict, is_additional: bool = False) -> bool:
    user_email = record.get("email", "")
    if not user_email:
        return False

    from_addr    = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email     = EMAIL_CONFIG["developer_email"] or from_addr
    full_name    = _full_name(record)
    username     = record.get("username", "—")
    systems_html = "".join(
        f'<li style="margin:5px 0;font-size:14px;color:#374151;">{s}</li>'
        for s in (record.get("systems") or [])
    )
    heading      = "Additional Access Approved" if is_additional else "Access Approved"
    intro        = (
        "Your request for additional system access has been <strong style='color:#15803d;'>approved</strong>. "
        "The following systems have been added to your account:"
        if is_additional else
        "Your access request for the <strong>RGMC Gateway</strong> has been "
        "<strong style='color:#15803d;'>approved</strong>. Your account has been created "
        "with the following credentials:"
    )
    username_block = "" if is_additional else f"""
      <div style="background:linear-gradient(135deg,#f8fafc,#f1f5f9);border:1px solid #e2e8f0;border-left:4px solid #C4972A;border-radius:8px;padding:22px 24px;margin-bottom:28px;text-align:center;">
        <p style="margin:0 0 8px;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.1em;">Your Username</p>
        <p style="margin:0;font-size:32px;font-weight:700;color:#1a120a;font-family:monospace;letter-spacing:.06em;">{username}</p>
        <p style="margin:10px 0 0;font-size:12px;color:#94a3b8;">Contact the IT department to set your password and complete account activation.</p>
      </div>"""
    systems_label = "Additional Systems Granted" if is_additional else "Systems Access Granted"

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #C4972A;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">{heading}</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">RGMC System Gateway</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{record.get('first_name','')}</strong>,</p>
      <p style="margin:0 0 28px;font-size:15px;line-height:1.7;color:#374151;">{intro}</p>
      {username_block}
      <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">{systems_label}</p>
      <ul style="margin:0 0 28px;padding:0 0 0 18px;line-height:1.9;">{systems_html}</ul>
      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">For any questions or assistance, please contact the IT department at
        <a href="mailto:{it_email}" style="color:#C4972A;text-decoration:none;font-weight:600;">{it_email}</a>.
      </p>
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    subject     = "Additional Systems Access Approved — RGMC Gateway" if is_additional else "Your RGMC Gateway Access Has Been Approved"
    msg         = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"]    = from_addr
    msg["To"]      = user_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [user_email])


def send_access_rejected_email(record: dict, remarks: str = None) -> bool:
    user_email = record.get("email", "")
    if not user_email:
        return False

    from_addr    = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email     = EMAIL_CONFIG["developer_email"] or from_addr
    systems_html = "".join(
        f'<li style="margin:5px 0;font-size:14px;color:#374151;">{s}</li>'
        for s in (record.get("systems") or [])
    )
    remarks_block = ""
    if remarks:
        remarks_html  = remarks.replace("\n", "<br>")
        remarks_block = f"""
      <div style="background:#fef2f2;border:1px solid rgba(220,38,38,.2);border-left:4px solid #dc2626;border-radius:0 6px 6px 0;padding:14px 16px;margin-bottom:24px;">
        <p style="margin:0 0 6px;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.08em;">Reason</p>
        <p style="margin:0;font-size:14px;color:#374151;line-height:1.6;">{remarks_html}</p>
      </div>"""

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #dc2626;">
      <h2 style="margin:0;font-size:22px;color:#f87171;">Access Request Not Approved</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">RGMC System Gateway</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{record.get('first_name','')}</strong>,</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        We regret to inform you that your access request for the <strong>RGMC Gateway</strong> has not been approved at this time.
      </p>
      {remarks_block}
      <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Systems Requested</p>
      <ul style="margin:0 0 28px;padding:0 0 0 18px;line-height:1.9;">{systems_html}</ul>
      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">
        If you believe this is in error or would like further clarification, please contact the IT department at
        <a href="mailto:{it_email}" style="color:#C4972A;text-decoration:none;font-weight:600;">{it_email}</a>.
      </p>
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = "Your RGMC Gateway Access Request — Not Approved"
    msg["From"]    = from_addr
    msg["To"]      = user_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [user_email])


def send_admin_granted_email(user_record: dict) -> bool:
    user_email = user_record.get("email", "")
    if not user_email:
        return False

    from_addr  = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    first_name = user_record.get("first_name", "")
    username   = user_record.get("username", "")
    admin_url  = (GATEWAY_BASE_URL or "").rstrip("/") + "/admin"

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #C4972A;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">Admin Access Granted</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">RGMC System Gateway</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{first_name}</strong>,</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        You have been granted <strong>Admin access</strong> to the RGMC Gateway. You can now manage user
        requests, update user system access, and configure available systems from the Admin Panel.
      </p>
      <div style="background:linear-gradient(135deg,#f8fafc,#f1f5f9);border:1px solid #e2e8f0;border-left:4px solid #C4972A;border-radius:0 8px 8px 0;padding:18px 20px;margin-bottom:28px;">
        <p style="margin:0 0 6px;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.1em;">Your Username</p>
        <p style="margin:0;font-size:24px;font-weight:700;color:#1a120a;font-family:monospace;">{username}</p>
      </div>
      {'<p style="margin:0 0 20px;font-size:14px;color:#374151;">Access the Admin Panel here:</p><a href="' + admin_url + '" style="display:inline-block;padding:12px 28px;background:#C4972A;color:#0d0a06;text-decoration:none;border-radius:7px;font-size:14px;font-weight:700;">' + admin_url + '</a>' if admin_url.strip('/') else ''}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = "Admin Access Granted — RGMC Gateway"
    msg["From"]    = from_addr
    msg["To"]      = user_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [user_email])


def send_developer_promoted_email(user_record: dict) -> bool:
    user_email = user_record.get("email", "")
    if not user_email:
        return False

    from_addr    = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    first_name   = user_record.get("first_name", "")
    username     = user_record.get("username", "")
    profile_url  = (GATEWAY_BASE_URL or "").rstrip("/") + "/profile"
    already_linked = bool(user_record.get("github_username"))

    github_block = "" if already_linked else f"""
      <div style="background:linear-gradient(135deg,#f8fafc,#f1f5f9);border:1px solid #e2e8f0;border-left:4px solid #24292f;border-radius:0 8px 8px 0;padding:18px 20px;margin-bottom:28px;">
        <p style="margin:0 0 8px;font-size:14px;font-weight:700;color:#1a120a;">Link your GitHub account</p>
        <p style="margin:0 0 14px;font-size:13px;color:#374151;line-height:1.6;">
          Connect GitHub from your profile so your work shows up on your Developer Performance profile —
          avatar, bio, repos, and contribution stats, all pulled in automatically.
        </p>
        {'<a href="' + profile_url + '" style="display:inline-block;padding:10px 22px;background:#24292f;color:#fff;text-decoration:none;border-radius:7px;font-size:13px;font-weight:700;">Connect GitHub on My Profile</a>' if profile_url.strip('/') else ''}
      </div>"""

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #C4972A;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">Developer Access Granted</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">RGMC System Gateway</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{first_name}</strong>,</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        You have been granted <strong>Developer access</strong> to the RGMC Gateway. You can now access the
        Developer Board, pick up dev items, and track your work from there.
      </p>
      <div style="background:linear-gradient(135deg,#f8fafc,#f1f5f9);border:1px solid #e2e8f0;border-left:4px solid #C4972A;border-radius:0 8px 8px 0;padding:18px 20px;margin-bottom:20px;">
        <p style="margin:0 0 6px;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.1em;">Your Username</p>
        <p style="margin:0;font-size:24px;font-weight:700;color:#1a120a;font-family:monospace;">{username}</p>
      </div>
      {github_block}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = "Developer Access Granted — RGMC Gateway"
    msg["From"]    = from_addr
    msg["To"]      = user_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [user_email])


def send_user_created_email(user_record: dict, created_by: str, password: str | None = None) -> bool:
    user_email = user_record.get("email", "")
    if not user_email:
        return False

    from datetime import datetime as _dt

    from_addr  = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email   = EMAIL_CONFIG["developer_email"] or from_addr
    first_name = user_record.get("first_name", "there")
    username   = user_record.get("username", "")
    full_name  = _full_name(user_record) or username

    created_at      = user_record.get("created_at", "")
    created_display = str(created_at) if created_at else ""
    if created_at:
        try:
            created_display = _dt.fromisoformat(str(created_at).replace("Z", "+00:00")).strftime("%B %d, %Y at %I:%M %p UTC")
        except Exception:
            pass

    roles = []
    if user_record.get("is_admin"):           roles.append("Admin")
    if user_record.get("is_developer"):       roles.append("Developer")
    if user_record.get("is_management"):      roles.append("Management")
    if user_record.get("is_department_head"): roles.append("Department Head")
    roles_display = ", ".join(roles) if roles else "Standard User"

    systems_list = user_record.get("systems") or []
    systems_html = "".join(
        f'<li style="margin:5px 0;font-size:14px;color:#374151;">{s}</li>'
        for s in systems_list
    ) or '<li style="margin:5px 0;font-size:14px;color:#94a3b8;list-style:none;margin-left:-18px;">No systems assigned yet</li>'

    password_block = "" if not password else f"""
      <div style="background:linear-gradient(135deg,#f8fafc,#f1f5f9);border:1px solid #e2e8f0;border-left:4px solid #C4972A;border-radius:0 8px 8px 0;padding:18px 20px;margin-bottom:20px;">
        <p style="margin:0 0 6px;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.1em;">Initial Password</p>
        <p style="margin:0;font-size:20px;font-weight:700;color:#1a120a;font-family:monospace;letter-spacing:.04em;">{password}</p>
        <p style="margin:10px 0 0;font-size:12px;color:#94a3b8;">Please change this password after your first sign-in.</p>
      </div>"""

    detail_pairs = [
        ("Full Name",    full_name or "—"),
        ("Company",      user_record.get("company", "")      or "—"),
        ("Department",   user_record.get("department", "")   or "—"),
        ("Position",     user_record.get("position", "")     or "—"),
        ("Viber Number", user_record.get("viber_number", "") or "—"),
        ("AnyDesk ID",   user_record.get("anydesk_id", "")   or "—"),
        ("Role(s)",      roles_display),
        ("Created By",   created_by or "—"),
        ("Created On",   created_display or "—"),
    ]
    detail_rows = "".join(
        f"""
        <tr style="{'background:#f8fafc;' if i % 2 == 0 else ''}">
          <td style="padding:11px 16px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;width:160px;border-bottom:1px solid #e2e8f0;">{label}</td>
          <td style="padding:11px 16px;font-size:14px;color:#1e293b;border-bottom:1px solid #e2e8f0;">{value}</td>
        </tr>"""
        for i, (label, value) in enumerate(detail_pairs)
    )

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #C4972A;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">Your Account Has Been Created</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">RGMC System Gateway</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{first_name}</strong>,</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        An account has been created for you on the <strong>RGMC Gateway</strong>. Your account details and system access are below.
      </p>
      <div style="background:linear-gradient(135deg,#f8fafc,#f1f5f9);border:1px solid #e2e8f0;border-left:4px solid #C4972A;border-radius:8px;padding:22px 24px;margin-bottom:20px;text-align:center;">
        <p style="margin:0 0 8px;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.1em;">Your Username</p>
        <p style="margin:0;font-size:32px;font-weight:700;color:#1a120a;font-family:monospace;letter-spacing:.06em;">{username}</p>
      </div>
      {password_block}
      <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Systems Access Included</p>
      <ul style="margin:0 0 28px;padding:0 0 0 18px;line-height:1.9;">{systems_html}</ul>
      <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Account Details</p>
      <table style="width:100%;border-collapse:collapse;margin-bottom:28px;border-radius:8px;overflow:hidden;">{detail_rows}</table>
      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">
        For any questions or assistance, please contact the IT department at
        <a href="mailto:{it_email}" style="color:#C4972A;text-decoration:none;font-weight:600;">{it_email}</a>.
      </p>
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = "Your RGMC Gateway Account Has Been Created"
    msg["From"]    = from_addr
    msg["To"]      = user_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [user_email])


def send_issue_resolved_email(
    issue: dict,
    resolution_notes: str,
    resolver_name: str,
    new_status: str,
    action_names: list | None = None,
    attachment_urls: list | None = None,
    dev_items: list | None = None,
    via_email: bool = False,
) -> bool:
    user_email = issue.get("email", "")
    if not user_email:
        logger.warning("Issue has no reporter email — skipping resolved notification")
        return False

    from_addr     = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email      = EMAIL_CONFIG["developer_email"] or from_addr
    site_name     = issue.get("site_name", "Unknown System")
    employee_name = issue.get("employee_name", "")
    raw_desc      = issue.get("description", "")
    title         = issue.get("title") or _field_preview(raw_desc, 80)

    def _he(s): return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    status_label = "Resolved" if new_status == "resolved" else "Closed"
    accent_color = "#15803d" if new_status == "resolved" else "#64748b"

    notes_block = ""
    if resolution_notes:
        notes_block = f"""
      <div style="margin-bottom:24px;">
        <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Resolution Notes</p>
        <div style="background:#f0fdf4;border:1px solid rgba(21,128,61,.18);border-left:4px solid #15803d;border-radius:0 6px 6px 0;padding:14px 16px;font-size:14px;line-height:1.6;color:#374151;">{_render_field_html(resolution_notes)}</div>
      </div>"""

    resolver_block = ""
    if resolver_name:
        resolver_block = f"""
      <p style="margin:0 0 24px;font-size:14px;color:#374151;">
        <span style="font-weight:700;color:#64748b;text-transform:uppercase;font-size:11px;letter-spacing:.06em;">Resolved by</span><br>
        <span style="font-size:15px;font-weight:600;color:#1e293b;">{_he(resolver_name)}</span>
      </p>"""

    via_email_block = ""
    if via_email:
        via_email_block = """
      <div style="margin-bottom:20px;padding:10px 14px;background:#eff6ff;border:1px solid rgba(37,99,235,.25);border-radius:6px;">
        <p style="margin:0;font-size:12px;font-weight:700;color:#1d4ed8;">&#9993;&nbsp; Resolved via email response</p>
      </div>"""

    actions_block = ""
    if action_names:
        pills = "".join(
            f'<span style="display:inline-block;margin:3px 4px 3px 0;padding:4px 12px;'
            f'background:#f0fdf4;border:1px solid rgba(21,128,61,.22);border-radius:20px;'
            f'font-size:13px;color:#15803d;font-weight:600;">&#10003;&nbsp;{_he(n)}</span>'
            for n in action_names
        )
        actions_block = f"""
      <div style="margin-bottom:24px;">
        <p style="margin:0 0 10px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Actions Taken</p>
        <div style="line-height:2;">{pills}</div>
      </div>"""

    dev_items_block = ""
    if dev_items:
        rows_html = "".join(
            f'<tr style="border-bottom:1px solid #f1f5f9;">'
            f'<td style="padding:9px 0;font-size:14px;color:#1e293b;line-height:1.4;">{_he(it.get("title") or "Untitled")}</td>'
            f'<td style="padding:9px 0;text-align:right;white-space:nowrap;">'
            f'<span style="display:inline-block;padding:2px 10px;background:#f0fdf4;border:1px solid rgba(21,128,61,.2);'
            f'border-radius:20px;font-size:12px;color:#15803d;font-weight:600;">&#10003;&nbsp;Done</span>'
            f'</td></tr>'
            for it in dev_items
        )
        dev_items_block = f"""
      <div style="margin-bottom:24px;">
        <p style="margin:0 0 10px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Work Completed</p>
        <table style="width:100%;border-collapse:collapse;">{rows_html}</table>
      </div>"""

    attachments_block = ""
    valid_urls = [u for u in (attachment_urls or []) if u][:5]
    if valid_urls:
        thumbs = "".join(
            f'<a href="{_he(u)}" style="display:inline-block;margin:0 6px 6px 0;vertical-align:top;">'
            f'<img src="{_he(u)}" width="120" height="90" '
            f'style="display:block;object-fit:cover;border-radius:6px;border:1px solid #e2e8f0;" alt="attachment">'
            f'</a>'
            for u in valid_urls
        )
        attachments_block = f"""
      <div style="margin-bottom:24px;">
        <p style="margin:0 0 10px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Resolution Attachments</p>
        <div>{thumbs}</div>
      </div>"""

    desc_preview = _he(raw_desc)
    if len(desc_preview) > 300:
        desc_preview = desc_preview[:300] + "…"

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid {accent_color};">
      <h2 style="margin:0;font-size:22px;color:#fff;">Issue {status_label}</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">{_he(site_name)}</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{_he(employee_name)}</strong>,</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        Your issue report for <strong>{_he(site_name)}</strong> has been marked as
        <strong style="color:{accent_color};">{status_label}</strong> by the IT team.
      </p>

      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:16px 20px;margin-bottom:24px;">
        <p style="margin:0 0 6px;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Your Original Report</p>
        <p style="margin:0 0 8px;font-size:15px;font-weight:600;color:#1e293b;">{_he(title)}</p>
        <p style="margin:0;font-size:13px;color:#64748b;line-height:1.6;">{desc_preview}</p>
      </div>

      {via_email_block}
      {notes_block}
      {resolver_block}
      {dev_items_block}
      {actions_block}
      {attachments_block}

      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">
        If the issue persists or you have further questions, please contact the IT department at
        <a href="mailto:{_he(it_email)}" style="color:#C4972A;text-decoration:none;font-weight:600;">{_he(it_email)}</a>.
      </p>
      {_confirm_fix_btn_html(issue.get("id"))}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"Your Issue Has Been {status_label} — {site_name}"
    msg["From"]    = from_addr
    msg["To"]      = user_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [user_email])


def _reporter_account_row_html(reporter_account: dict | None) -> str:
    if not reporter_account:
        return ""
    def _he(s): return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    acct_name = (
        reporter_account.get("display_name") or
        f"{reporter_account.get('first_name','')} {reporter_account.get('last_name','')}".strip() or
        reporter_account.get("username", "")
    )
    tail = ", ".join(x for x in [reporter_account.get("username", ""), reporter_account.get("department", "")] if x)
    value = f"{_he(acct_name)} ({_he(tail)})" if tail else _he(acct_name)
    return f"""
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">GATEWAY ACCOUNT</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{value}</td>
        </tr>"""


def send_issue_confirm_fix_email(issue: dict, reporter_account: dict | None, recipient_email: str) -> bool:
    """Notifies the assignee (or IT team, if unassigned) that the reporter
    confirmed the fix worked, via the link in their resolved-issue email."""
    if not recipient_email:
        logger.warning("No recipient resolved — skipping confirm-fix notification")
        return False

    from_addr     = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email      = EMAIL_CONFIG["developer_email"] or from_addr
    site_name     = issue.get("site_name", "Unknown System")
    raw_desc      = issue.get("description", "")
    title         = issue.get("title") or _field_preview(raw_desc, 80)
    ticket_number = issue.get("ticket_number") or ""
    employee_name = issue.get("employee_name", "")

    def _he(s): return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    ticket_row = f"""
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">TICKET</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-family:monospace;font-weight:700;">{_he(ticket_number)}</td>
        </tr>""" if ticket_number else ""

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #15803d;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">Reporter Confirmed the Fix</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">{_he(site_name)}</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 20px;font-size:15px;line-height:1.7;color:#374151;">
        <strong>{_he(employee_name)}</strong> confirmed that the resolution worked — the fix held on their end.
      </p>

      <table style="width:100%;border-collapse:collapse;margin-bottom:24px;border-radius:8px;overflow:hidden;">
        {ticket_row}
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">SYSTEM</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(site_name)}</td>
        </tr>
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">REPORTER</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{_he(employee_name)}</td>
        </tr>
        {_reporter_account_row_html(reporter_account)}
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;">ISSUE</td>
          <td style="padding:10px 14px;font-weight:600;">{_he(title)}</td>
        </tr>
      </table>

      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">
        No further action is needed — this ticket is now considered fully closed out.
      </p>
      {_ticket_btn_html(issue.get("id"))}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"[Fix Confirmed] {title} — {site_name}"
    msg["From"]    = from_addr
    msg["To"]      = recipient_email
    msg["Reply-To"] = issue.get("email", from_addr)
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [recipient_email])


def send_issue_reopened_email(
    issue: dict,
    issue_description: str,
    confirm_steps: str,
    reporter_account: dict | None,
    recipient_email: str,
) -> bool:
    """Notifies the assignee (or IT team, if unassigned) that the reporter
    says the fix didn't hold and the ticket has been reopened."""
    if not recipient_email:
        logger.warning("No recipient resolved — skipping reopen notification")
        return False

    from_addr     = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email      = EMAIL_CONFIG["developer_email"] or from_addr
    site_name     = issue.get("site_name", "Unknown System")
    raw_desc      = issue.get("description", "")
    title         = issue.get("title") or _field_preview(raw_desc, 80)
    ticket_number = issue.get("ticket_number") or ""
    employee_name = issue.get("employee_name", "")

    def _he(s): return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    ticket_row = f"""
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">TICKET</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-family:monospace;font-weight:700;">{_he(ticket_number)}</td>
        </tr>""" if ticket_number else ""

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #dc2626;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">Ticket Reopened by Reporter</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">{_he(site_name)}</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 20px;font-size:15px;line-height:1.7;color:#374151;">
        <strong>{_he(employee_name)}</strong> says the fix didn't hold. This ticket has been automatically
        reopened and set back to <strong style="color:#dc2626;">Open</strong>.
      </p>

      <table style="width:100%;border-collapse:collapse;margin-bottom:24px;border-radius:8px;overflow:hidden;">
        {ticket_row}
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">SYSTEM</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(site_name)}</td>
        </tr>
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">REPORTER</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{_he(employee_name)}</td>
        </tr>
        {_reporter_account_row_html(reporter_account)}
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;">ISSUE</td>
          <td style="padding:10px 14px;font-weight:600;">{_he(title)}</td>
        </tr>
      </table>

      <div style="margin-bottom:20px;">
        <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">What's still wrong</p>
        <div style="background:#fef2f2;border:1px solid rgba(220,38,38,.18);border-left:4px solid #dc2626;border-radius:0 6px 6px 0;padding:14px 16px;font-size:14px;line-height:1.6;color:#374151;">{_he(issue_description).replace(chr(10), '<br>')}</div>
      </div>

      <div style="margin-bottom:20px;">
        <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Steps the reporter took to confirm</p>
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:14px 16px;font-size:14px;line-height:1.6;color:#374151;">{_he(confirm_steps).replace(chr(10), '<br>')}</div>
      </div>

      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">
        Please follow up with the reporter at
        <a href="mailto:{_he(issue.get('email', it_email))}" style="color:#C4972A;text-decoration:none;font-weight:600;">{_he(issue.get('email', it_email))}</a>.
      </p>
      {_ticket_btn_html(issue.get("id"))}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"[Ticket Reopened] {title} — {site_name}"
    msg["From"]    = from_addr
    msg["To"]      = recipient_email
    msg["Reply-To"] = issue.get("email", from_addr)
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [recipient_email])


def send_issue_assigned_email(issue: dict, developer: dict, assigned_by_name: str, action_token: str | None = None) -> bool:
    dev_email = developer.get("email", "")
    if not dev_email:
        logger.warning("Developer has no email — skipping assignment notification")
        return False

    from_addr     = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email      = EMAIL_CONFIG["developer_email"] or from_addr
    first_name    = developer.get("first_name") or developer.get("username", "")
    site_name     = issue.get("site_name", "Unknown System")
    raw_desc      = issue.get("description", "")
    title         = issue.get("title") or _field_preview(raw_desc, 80)
    error_code    = issue.get("error_code") or ""
    description_html = raw_desc.replace("\n", "<br>")
    attachment_urls = [u for u in (issue.get("attachment_urls") or []) if u]

    def _he(s): return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    ticket_number = issue.get("ticket_number") or ""
    ticket_row = f"""
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">TICKET</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-family:monospace;font-weight:700;">{_he(ticket_number)}</td>
        </tr>""" if ticket_number else ""

    error_code_row = f"""
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#dc2626;border-bottom:1px solid #e2e8f0;">ERROR CODE</td>
          <td style="padding:10px 14px;font-weight:600;color:#dc2626;border-bottom:1px solid #e2e8f0;">{_he(error_code)}</td>
        </tr>""" if error_code else ""

    viber_row = f"""
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">VIBER / PHONE</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{_he(issue.get('viber_number',''))}</td>
        </tr>""" if issue.get("viber_number") else ""

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:620px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #C4972A;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">Issue Assigned to You</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">{_he(site_name)}</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{_he(first_name)}</strong>,</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        An issue has been assigned to you by <strong>{_he(assigned_by_name)}</strong>. Please review the details below.
      </p>

      <table style="width:100%;border-collapse:collapse;margin-bottom:24px;border-radius:8px;overflow:hidden;">
        {ticket_row}
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">SYSTEM</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(site_name)}</td>
        </tr>
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">REPORTER</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{_he(issue.get('employee_name',''))}</td>
        </tr>
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">COMPANY</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{_he(issue.get('company_name',''))}</td>
        </tr>
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">DEPARTMENT</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{_he(issue.get('department',''))}</td>
        </tr>
        {viber_row}{error_code_row}
      </table>

      <div style="margin-bottom:24px;">
        <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Issue</p>
        <p style="margin:0 0 10px;font-size:16px;font-weight:600;color:#1e293b;">{_he(title)}</p>
        <div style="background:#f8fafc;border-left:4px solid #C4972A;padding:14px 16px;border-radius:0 6px 6px 0;font-size:14px;line-height:1.6;color:#374151;">{description_html}</div>
        {f'<p style="margin:12px 0 0;font-size:13px;color:#64748b;">&#128206; {len(attachment_urls)} attachment(s) from the original report included.</p>' if attachment_urls else ''}
      </div>

      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">
        For questions, contact the IT department at
        <a href="mailto:{_he(it_email)}" style="color:#C4972A;text-decoration:none;font-weight:600;">{_he(it_email)}</a>.
      </p>
      {_ticket_btn_html(issue.get("id"))}
      {_email_resolve_action_html(action_token)}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"[Issue Assigned] {title} — {site_name}"
    msg["From"]    = from_addr
    msg["To"]      = dev_email
    msg["Reply-To"] = issue.get("email", from_addr)
    msg.attach(MIMEText(html, "html"))
    _attach_remote_files(msg, attachment_urls)
    return _smtp_send(msg, [dev_email])


def send_task_status_email(
    task: dict,
    issue: dict,
    old_status: str,
    new_status: str,
    changed_by: str,
    action_names: list | None = None,
    attachment_urls: list | None = None,
) -> bool:
    user_email = issue.get("email", "")
    if not user_email:
        return False

    from_addr  = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    site_name  = issue.get("site_name", "Unknown System")

    STATUS_LABELS = {
        "open":        "Open",
        "in_progress": "In Progress",
        "for_review":  "Under Review",
        "done":        "Done",
    }
    STATUS_COLORS = {
        "open":        "#6b7280",
        "in_progress": "#3b82f6",
        "for_review":  "#f59e0b",
        "done":        "#15803d",
    }

    new_label  = STATUS_LABELS.get(new_status, new_status)
    new_color  = STATUS_COLORS.get(new_status, "#64748b")
    task_name  = task.get("task_name", "")
    ticket_num = issue.get("ticket_number")

    def _he(s): return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    ticket_row = f"""
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:12px;color:#64748b;text-transform:uppercase;letter-spacing:.06em;width:140px;border-bottom:1px solid #e2e8f0;">Ticket</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-family:monospace;font-weight:700;">{_he(ticket_num)}</td>
        </tr>""" if ticket_num else ""

    # Resolution fields — only shown when status becomes done
    actions_block = ""
    if new_status == "done" and action_names:
        pills = "".join(
            f'<span style="display:inline-block;margin:3px 4px 3px 0;padding:4px 12px;'
            f'background:#f0fdf4;border:1px solid rgba(21,128,61,.22);border-radius:20px;'
            f'font-size:13px;color:#15803d;font-weight:600;">&#10003;&nbsp;{_he(n)}</span>'
            for n in action_names
        )
        actions_block = f"""
      <div style="margin-bottom:24px;">
        <p style="margin:0 0 10px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Actions Taken</p>
        <div style="line-height:2;">{pills}</div>
      </div>"""

    attachments_block = ""
    if new_status == "done":
        valid_urls = [u for u in (attachment_urls or []) if u][:5]
        if valid_urls:
            thumbs = "".join(
                f'<a href="{_he(u)}" style="display:inline-block;margin:0 6px 6px 0;vertical-align:top;">'
                f'<img src="{_he(u)}" width="120" height="90" '
                f'style="display:block;object-fit:cover;border-radius:6px;border:1px solid #e2e8f0;" alt="attachment">'
                f'</a>'
                for u in valid_urls
            )
            attachments_block = f"""
      <div style="margin-bottom:24px;">
        <p style="margin:0 0 10px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Resolution Attachments</p>
        <div>{thumbs}</div>
      </div>"""

    footer_note = (
        "Your issue has been resolved by the team. If the problem persists, please submit a new report."
        if new_status == "done"
        else "You will be notified again when the status changes further or when your issue is fully resolved."
    )

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid {new_color};">
      <h2 style="margin:0;font-size:22px;color:#fff;">Task Update</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">{_he(site_name)}</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        A task linked to your issue has been updated. Here are the latest details:
      </p>

      <table style="width:100%;border-collapse:collapse;margin-bottom:24px;border-radius:8px;overflow:hidden;">
        {ticket_row}
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:12px;color:#64748b;text-transform:uppercase;letter-spacing:.06em;width:140px;border-bottom:1px solid #e2e8f0;">Task</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(task_name)}</td>
        </tr>
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:12px;color:#64748b;text-transform:uppercase;letter-spacing:.06em;border-bottom:1px solid #e2e8f0;">New Status</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">
            <span style="display:inline-block;padding:3px 12px;background:{new_color};border-radius:20px;color:#fff;font-size:12px;font-weight:700;">{_he(new_label)}</span>
          </td>
        </tr>
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:12px;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Updated By</td>
          <td style="padding:10px 14px;">{_he(changed_by)}</td>
        </tr>
      </table>

      {actions_block}
      {attachments_block}

      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">{footer_note}</p>
      {_ticket_btn_html(issue.get("id"))}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    subject = f"Task Update: {new_label} — {site_name}"
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"]    = from_addr
    msg["To"]      = user_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [user_email])


def _qr_block_html(ticket_url: str, heading: str = "Share via QR Code", sublabel: str = "Scan to open ticket") -> str:
    if not ticket_url:
        return ""
    qr_img = f"https://api.qrserver.com/v1/create-qr-code/?size=150x150&data={_url_quote(ticket_url, safe='')}&margin=10&format=png"
    return (f'<div style="text-align:center;margin:20px 0 16px;">'
            f'<p style="margin:0 0 8px;font-size:11px;font-weight:700;color:#64748b;'
            f'text-transform:uppercase;letter-spacing:.06em;">{heading}</p>'
            f'<a href="{ticket_url}" style="display:inline-block;background:#fff;'
            f'border:1px solid #e2e8f0;border-radius:6px;padding:8px;line-height:0;">'
            f'<img src="{qr_img}" width="150" height="150" alt="QR Code" '
            f'style="display:block;border:0;"></a>'
            f'<p style="margin:6px 0 0;font-size:11px;color:#94a3b8;">{sublabel}</p>'
            f'</div>')


def _ticket_btn_html(issue_id: str | None) -> str:
    if not issue_id:
        return ""
    base = (GATEWAY_BASE_URL or "").rstrip("/")
    url  = f"{base}/admin/issues/{issue_id}"
    return (f'<div style="margin-top:24px;">'
            f'{_qr_block_html(url)}'
            f'<a href="{url}" style="display:inline-block;padding:12px 28px;background:#C4972A;'
            f'color:#0d0a06;text-decoration:none;border-radius:7px;font-size:14px;font-weight:700;'
            f'letter-spacing:.02em;">View Ticket &rarr;</a></div>')


def _epic_btn_html(epic_id: str | None) -> str:
    if not epic_id:
        return ""
    base = (GATEWAY_BASE_URL or "").rstrip("/")
    url  = f"{base}/epics/{epic_id}"
    return (f'<div style="margin-top:24px;">'
            f'{_qr_block_html(url, heading="Share via QR Code", sublabel="Scan to open epic")}'
            f'<a href="{url}" style="display:inline-block;padding:12px 28px;background:#C4972A;'
            f'color:#0d0a06;text-decoration:none;border-radius:7px;font-size:14px;font-weight:700;'
            f'letter-spacing:.02em;">View Epic &rarr;</a></div>')


def _email_resolve_action_html(action_token: str | None) -> str:
    if not action_token:
        return ""
    base       = (GATEWAY_BASE_URL or "").rstrip("/")
    action_url = f"{base}/issues/act/{action_token}"
    return f"""
      <div style="margin-top:20px;padding:18px 22px;background:#fffbeb;border:1px solid rgba(196,151,42,.3);border-radius:8px;">
        <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:#92400e;text-transform:uppercase;letter-spacing:.05em;">Resolve without logging in</p>
        <p style="margin:0 0 14px;font-size:13px;color:#374151;line-height:1.6;">
          You can mark this ticket as resolved or leave a comment directly from this email &mdash; no gateway login required.
          Resolving this way will be recorded as <strong>&ldquo;Resolved via email response.&rdquo;</strong>
        </p>
        <a href="{action_url}" style="display:inline-block;padding:12px 28px;background:#15803d;color:#fff;text-decoration:none;border-radius:7px;font-size:14px;font-weight:700;letter-spacing:.02em;">Resolve / Comment &rarr;</a>
      </div>"""


def _confirm_fix_btn_html(issue_id: str | None) -> str:
    if not issue_id:
        return ""
    base        = (GATEWAY_BASE_URL or "").rstrip("/")
    confirm_url = f"{base}/api/public/issues/{issue_id}/confirm-fix"
    ticket_url  = f"{base}/admin/issues/{issue_id}"
    return f"""
      {_qr_block_html(confirm_url, heading="Scan QR Code to Confirm", sublabel="Scan to confirm fix")}
      <div style="margin-top:28px;padding:20px 24px;background:#f0fdf4;border:1px solid rgba(21,128,61,.18);border-top:3px solid #15803d;border-radius:0 0 8px 8px;">
        <p style="margin:0 0 6px;font-size:13px;font-weight:700;color:#166534;text-transform:uppercase;letter-spacing:.05em;">Was your issue resolved?</p>
        <p style="margin:0 0 16px;font-size:13px;color:#374151;line-height:1.6;">
          If the fix worked on your end, please confirm so our team knows the issue is fully resolved.
        </p>
        <table style="border-collapse:collapse;">
          <tr>
            <td style="padding-right:10px;">
              <a href="{confirm_url}" style="display:inline-block;padding:11px 24px;background:#15803d;color:#fff;text-decoration:none;border-radius:7px;font-size:14px;font-weight:700;letter-spacing:.02em;">&#10003;&nbsp; Yes, It&#39;s Fixed</a>
            </td>
            <td>
              <a href="{ticket_url}" style="display:inline-block;padding:11px 20px;background:#fff;color:#374151;text-decoration:none;border-radius:7px;font-size:13px;font-weight:600;border:1px solid #d1d5db;">View Ticket</a>
            </td>
          </tr>
        </table>
        <p style="margin:12px 0 0;font-size:11px;color:#94a3b8;">
          Still having issues? Contact IT at the email above.
        </p>
      </div>"""


_TICKET_TYPE_LABELS = {
    'service_request':  'Service Request',
    'incident_problem': 'Incident / Problem',
    'change_request':   'Change Request',
    'request':          'Request',
    'incident_report':  'Incident Report',
}
_IMPACT_LABELS = {
    'high':   'High — Company Wide',
    'medium': 'Medium — Department to Team Wide',
    'low':    'Low — Single Person / User',
}
_URGENCY_LABELS = {
    'high':   'High — Immediate',
    'medium': 'Medium — Needs Prompt Action',
    'low':    'Low — Can Wait',
}
_PRIORITY_LABELS = {
    'P1': 'P1 — Critical / Show Stopper',
    'P2': 'P2 — High Risk',
    'P3': 'P3 — Medium Risk',
    'P4': 'P4 — Low Risk',
}


def send_helpdesk_email(form_data: dict, ticket_number: str | None, attachments: list | None = None, issue_id: str | None = None) -> bool:
    developer_email = EMAIL_CONFIG["developer_email"]
    if not developer_email:
        logger.warning("DEVELOPER_EMAIL not set — skipping helpdesk email")
        return False

    from_addr  = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    ticket_ref = ticket_number or "—"
    tt_label   = _TICKET_TYPE_LABELS.get(form_data.get("ticket_type", ""), form_data.get("ticket_type", "—"))
    impact_lbl = _IMPACT_LABELS.get(form_data.get("business_impact", ""), form_data.get("business_impact", "—") or "—")
    urgency_lbl= _URGENCY_LABELS.get(form_data.get("urgency", ""), form_data.get("urgency", "—") or "—")
    priority_lbl = _PRIORITY_LABELS.get(form_data.get("priority", ""), form_data.get("priority", "—") or "—")
    desc_html  = _render_field_html(form_data.get("description") or "")

    def _opt_row(label, value, shade=False):
        if not value:
            return ""
        bg = ' style="background:#f1f5f9;"' if shade else ''
        return (f'<tr{bg}>'
                f'<td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:180px;border-bottom:1px solid #e2e8f0;">{label}</td>'
                f'<td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{value}</td>'
                f'</tr>')

    rows_html = (
        _opt_row("TICKET NUMBER", f'<strong style="font-family:monospace;">{_he(ticket_ref)}</strong>', shade=True) +
        _opt_row("TICKET TYPE",   _he(tt_label)) +
        _opt_row("NAME",          _he(form_data.get("employee_name", "")), shade=True) +
        _opt_row("EMAIL",         _he(form_data.get("email", ""))) +
        _opt_row("VIBER / PHONE", _he(form_data.get("viber_number", "")), shade=True) +
        _opt_row("COMPANY",       _he(form_data.get("company_name", ""))) +
        _opt_row("DEPARTMENT",    _he(form_data.get("department", "")), shade=True) +
        _opt_row("ANYDESK ID",    _he(form_data.get("anydesk_id", ""))) +
        _opt_row("CATEGORY",      _he(form_data.get("request_category", "")), shade=True) +
        _opt_row("SUB-CATEGORY",  _he(form_data.get("request_subcategory", ""))) +
        _opt_row("REQUEST TYPE",  _he(form_data.get("request_type_name", "")), shade=True) +
        _opt_row("BUSINESS IMPACT", _he(impact_lbl)) +
        _opt_row("URGENCY",       _he(urgency_lbl), shade=True) +
        _opt_row("PRIORITY",      _he(priority_lbl))
    )

    title_block = ""
    if form_data.get("title"):
        title_block = f'<p style="margin:0 0 8px;font-size:16px;font-weight:600;color:#1e293b;">{_he(form_data["title"])}</p>'

    attach_note = ""
    if attachments:
        attach_note = f'<p style="margin-top:16px;color:#64748b;font-size:13px;">&#128206; {len(attachments)} attachment(s) included.</p>'

    html_body = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:640px;margin:0 auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.1);">
    <div style="background:linear-gradient(135deg,#1e293b 0%,#0f172a 100%);padding:24px 28px;color:#fff;">
      <h2 style="margin:0;font-size:20px;">IT Helpdesk Ticket</h2>
      <p style="margin:4px 0 0;opacity:.7;font-size:14px;font-family:monospace;">{ticket_ref}</p>
    </div>
    <div style="padding:24px 28px;">
      <table style="width:100%;border-collapse:collapse;margin-bottom:24px;">
        {rows_html}
      </table>
      <h3 style="margin:0 0 8px;font-size:15px;color:#1e293b;">Description</h3>
      {title_block}
      <div style="background:#f8fafc;border-left:4px solid #2563eb;padding:14px 16px;border-radius:0 6px 6px 0;font-size:14px;line-height:1.6;">{desc_html}</div>
      {attach_note}
      {_ticket_btn_html(issue_id)}
    </div>
    <div style="background:#f1f5f9;padding:12px 28px;font-size:12px;color:#94a3b8;">Sent via RGMC IT Online Helpdesk</div>
  </div>
</body>
</html>"""

    msg = MIMEMultipart("mixed")
    msg["Subject"]  = f"[Helpdesk] {ticket_ref} — {tt_label}"
    msg["From"]     = from_addr
    msg["To"]       = developer_email
    msg["Reply-To"] = form_data.get("email", from_addr)
    msg.attach(MIMEText(html_body, "html"))

    for att in (attachments or []):
        part = MIMEBase("application", "octet-stream")
        part.set_payload(att["data"])
        encoders.encode_base64(part)
        part.add_header("Content-Disposition", f'attachment; filename="{att["filename"]}"')
        msg.attach(part)

    return _smtp_send(msg, [developer_email])


def send_helpdesk_confirmation_email(form_data: dict, ticket_number: str | None, issue_id: str | None = None) -> bool:
    user_email = form_data.get("email", "")
    if not user_email:
        logger.warning("Helpdesk submission has no reporter email — skipping confirmation")
        return False

    from_addr    = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email     = EMAIL_CONFIG["developer_email"] or from_addr
    ticket_ref   = ticket_number or "—"
    first_name   = (form_data.get("employee_name") or "").split()[0] if form_data.get("employee_name") else "there"
    tt_label     = _TICKET_TYPE_LABELS.get(form_data.get("ticket_type", ""), form_data.get("ticket_type", "—"))
    priority_lbl = _PRIORITY_LABELS.get(form_data.get("priority", ""), form_data.get("priority") or "—")

    def _he(s): return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    def _opt_row(label, value, shade=False):
        if not value:
            return ""
        bg = ' style="background:#f1f5f9;"' if shade else ''
        return (f'<tr{bg}>'
                f'<td style="padding:9px 14px;font-weight:600;font-size:12px;color:#64748b;width:160px;border-bottom:1px solid #e2e8f0;">{label}</td>'
                f'<td style="padding:9px 14px;font-size:14px;border-bottom:1px solid #e2e8f0;">{_he(value)}</td>'
                f'</tr>')

    rows_html = (
        _opt_row("TICKET TYPE",  tt_label, shade=True) +
        _opt_row("COMPANY",      form_data.get("company_name", "")) +
        _opt_row("DEPARTMENT",   form_data.get("department", ""), shade=True) +
        _opt_row("CATEGORY",     form_data.get("request_category", "")) +
        _opt_row("SUB-CATEGORY", form_data.get("request_subcategory", ""), shade=True) +
        _opt_row("REQUEST TYPE", form_data.get("request_type_name", "")) +
        _opt_row("PRIORITY",     priority_lbl, shade=True)
    )

    desc_html  = _render_field_html(form_data.get("description") or "")
    title_block = ""
    if form_data.get("title"):
        title_block = f'<p style="margin:0 0 6px;font-size:15px;font-weight:600;color:#1e293b;">{_he(form_data["title"])}</p>'

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:620px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #C4972A;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">Ticket Received</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;font-family:monospace;">{_he(ticket_ref)}</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{_he(first_name)}</strong>,</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        Your IT helpdesk ticket has been <strong style="color:#15803d;">received</strong> and will be attended to shortly. Here is a summary of your submission:
      </p>

      <div style="background:linear-gradient(135deg,#f8fafc,#f1f5f9);border:1px solid #e2e8f0;border-left:4px solid #C4972A;border-radius:0 8px 8px 0;padding:16px 20px;margin-bottom:24px;text-align:center;">
        <p style="margin:0 0 6px;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.1em;">Your Ticket Number</p>
        <p style="margin:0;font-size:28px;font-weight:700;color:#1a120a;font-family:monospace;letter-spacing:.06em;">{_he(ticket_ref)}</p>
        <p style="margin:8px 0 0;font-size:12px;color:#94a3b8;">Please keep this reference for follow-ups.</p>
      </div>

      <table style="width:100%;border-collapse:collapse;margin-bottom:24px;">
        {rows_html}
      </table>

      <div style="margin-bottom:24px;">
        <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Your Description</p>
        {title_block}
        <div style="background:#f8fafc;border-left:4px solid #2563eb;padding:14px 16px;border-radius:0 6px 6px 0;font-size:14px;line-height:1.6;color:#374151;">{desc_html}</div>
      </div>

      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">
        Our IT team will review your ticket and get back to you as soon as possible.
        For urgent concerns, you may reach us directly at
        <a href="mailto:{_he(it_email)}" style="color:#C4972A;text-decoration:none;font-weight:600;">{_he(it_email)}</a>.
      </p>
      {_ticket_btn_html(issue_id)}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; IT Online Helpdesk</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"[Helpdesk] Ticket {ticket_ref} Received — RGMC IT"
    msg["From"]    = from_addr
    msg["To"]      = user_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [user_email])


def send_issue_promoted_to_epic_email(issue: dict, epic: dict, promoted_by_name: str) -> bool:
    developer_email = EMAIL_CONFIG["developer_email"]
    if not developer_email:
        logger.warning("DEVELOPER_EMAIL not set — skipping promote-epic email")
        return False

    from_addr   = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email    = developer_email
    site_name   = issue.get("site_name", "Unknown System")
    raw_desc    = issue.get("description", "")
    title       = issue.get("title") or _field_preview(raw_desc, 80)
    epic_name   = epic.get("epic_name", "")
    epic_id     = epic.get("epic_id", "")
    ticket_number = issue.get("ticket_number") or ""

    def _he(s): return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    ticket_row = f"""
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">TICKET</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-family:monospace;font-weight:700;">{_he(ticket_number)}</td>
        </tr>""" if ticket_number else ""

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:620px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #C4972A;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">Issue Promoted to Epic</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">{_he(site_name)}</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 20px;font-size:15px;line-height:1.7;color:#374151;">
        <strong>{_he(promoted_by_name)}</strong> promoted an issue to an epic on the Developer Board.
      </p>

      <table style="width:100%;border-collapse:collapse;margin-bottom:24px;border-radius:8px;overflow:hidden;">
        {ticket_row}
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">SYSTEM</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(site_name)}</td>
        </tr>
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">REPORTER</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{_he(issue.get('employee_name', ''))}</td>
        </tr>
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">COMPANY</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{_he(issue.get('company_name', ''))}</td>
        </tr>
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">ISSUE</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(title)}</td>
        </tr>
      </table>

      <div style="background:#1a120a;border:1px solid rgba(196,151,42,0.35);border-radius:8px;padding:16px 20px;margin-bottom:24px;">
        <div style="font-size:11px;font-weight:700;color:rgba(196,151,42,0.75);letter-spacing:.06em;text-transform:uppercase;margin-bottom:6px;">Epic Created</div>
        <div style="font-size:15px;font-weight:700;color:#C4972A;">{_he(epic_name)}</div>
        {f'<div style="font-size:11px;color:rgba(255,255,255,.4);margin-top:4px;font-family:monospace;">{_he(epic_id[:8])}…</div>' if epic_id else ''}
      </div>

      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">
        You can manage this epic on the Developer Board at
        <a href="mailto:{_he(it_email)}" style="color:#C4972A;text-decoration:none;font-weight:600;">{_he(it_email)}</a>.
      </p>
      {_ticket_btn_html(issue.get("id"))}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"[Issue → Epic] {title} — {site_name}"
    msg["From"]    = from_addr
    msg["To"]      = it_email
    msg["Reply-To"] = issue.get("email", from_addr)
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [it_email])


def send_epic_item_created_email(epic: dict, item: dict, created_by_name: str) -> bool:
    """Notifies the person who originally reported an epic (who may never
    have had a gateway account — reporter_name/email are copied onto the
    epic at promotion time, not looked up live) that a new work item was
    added underneath it."""
    reporter_email = (epic.get("reporter_email") or "").strip()
    if not reporter_email:
        return False

    from_addr     = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email      = EMAIL_CONFIG["developer_email"] or from_addr
    reporter_name = epic.get("reporter_name") or "there"
    epic_name     = epic.get("epic_name", "")
    epic_id       = epic.get("epic_id", "")
    item_title    = item.get("title") or "Untitled item"

    def _he(s): return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #C4972A;">
      <h2 style="margin:0;font-size:22px;color:#fff;">New Work Item Added</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">{_he(epic_name)}</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{_he(reporter_name)}</strong>,</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        <strong>{_he(created_by_name)}</strong> added a new work item under the epic you reported,
        <strong>{_he(epic_name)}</strong>.
      </p>

      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:16px 20px;margin-bottom:24px;">
        <p style="margin:0 0 6px;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">New Item</p>
        <p style="margin:0;font-size:15px;font-weight:600;color:#1e293b;">{_he(item_title)}</p>
      </div>

      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">
        You can track progress on this epic, or reach the IT team, at
        <a href="mailto:{_he(it_email)}" style="color:#C4972A;text-decoration:none;font-weight:600;">{_he(it_email)}</a>.
      </p>
      {_epic_btn_html(epic_id)}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"New Item Added to Your Epic — {epic_name}"
    msg["From"]    = from_addr
    msg["To"]      = reporter_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [reporter_email])


def send_epic_item_done_email(epic: dict, item: dict, completed_by_name: str) -> bool:
    """Notifies the epic's reporter whenever a single work item underneath
    it is completed (independent of whether every item in the epic is done
    yet — that triggers the epic's own auto-resolve/auto-done flow)."""
    reporter_email = (epic.get("reporter_email") or "").strip()
    if not reporter_email:
        return False

    from_addr     = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email      = EMAIL_CONFIG["developer_email"] or from_addr
    reporter_name = epic.get("reporter_name") or "there"
    epic_name     = epic.get("epic_name", "")
    epic_id       = epic.get("epic_id", "")
    item_title    = item.get("title") or "Untitled item"

    def _he(s): return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #15803d;">
      <h2 style="margin:0;font-size:22px;color:#fff;">Work Item Completed</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">{_he(epic_name)}</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{_he(reporter_name)}</strong>,</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        <strong>{_he(completed_by_name)}</strong> marked a work item as done under the epic you reported,
        <strong>{_he(epic_name)}</strong>.
      </p>

      <div style="background:#f0fdf4;border:1px solid rgba(21,128,61,.18);border-left:4px solid #15803d;border-radius:0 6px 6px 0;padding:16px 20px;margin-bottom:24px;">
        <p style="margin:0 0 6px;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Completed Item</p>
        <p style="margin:0;font-size:15px;font-weight:600;color:#1e293b;">&#10003;&nbsp;{_he(item_title)}</p>
      </div>

      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">
        You can track progress on this epic, or reach the IT team, at
        <a href="mailto:{_he(it_email)}" style="color:#C4972A;text-decoration:none;font-weight:600;">{_he(it_email)}</a>.
      </p>
      {_epic_btn_html(epic_id)}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"Work Item Completed — {epic_name}"
    msg["From"]    = from_addr
    msg["To"]      = reporter_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [reporter_email])


def send_epic_approval_decision_email(epic: dict, decision: str, remarks: str | None, decided_by_name: str) -> bool:
    """Notifies the epic's reporter once an admin/management member approves
    or rejects it. `decision` is 'approved' or 'rejected'."""
    reporter_email = (epic.get("reporter_email") or "").strip()
    if not reporter_email:
        return False

    from_addr     = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email      = EMAIL_CONFIG["developer_email"] or from_addr
    reporter_name = epic.get("reporter_name") or "there"
    epic_name     = epic.get("epic_name", "")
    epic_id       = epic.get("epic_id", "")
    is_approved   = decision == "approved"
    accent        = "#15803d" if is_approved else "#D85858"
    label         = "Approved" if is_approved else "Not Approved"
    box_bg        = "#f0fdf4" if is_approved else "rgba(216,88,88,0.08)"
    box_border    = "rgba(21,128,61,.18)" if is_approved else "rgba(216,88,88,.3)"
    verb          = "approved, and work can begin" if is_approved else "not approved at this time"

    def _he(s): return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    remarks_html = f"""
      <div style="margin-top:14px;">
        <p style="margin:0 0 6px;font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Remarks</p>
        <p style="margin:0;font-size:14px;color:#374151;line-height:1.6;white-space:pre-wrap;">{_he(remarks)}</p>
      </div>""" if remarks else ""

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid {accent};">
      <h2 style="margin:0;font-size:22px;color:#fff;">Epic {label}</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">{_he(epic_name)}</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{_he(reporter_name)}</strong>,</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        <strong>{_he(decided_by_name)}</strong> reviewed the epic you reported, <strong>{_he(epic_name)}</strong>,
        and it was {verb}.
      </p>

      <div style="background:{box_bg};border:1px solid {box_border};border-left:4px solid {accent};border-radius:0 6px 6px 0;padding:16px 20px;">
        <p style="margin:0;font-size:15px;font-weight:600;color:#1e293b;">{label}</p>
        {remarks_html}
      </div>

      <p style="margin:24px 0 0;font-size:13px;color:#64748b;line-height:1.7;">
        You can track this epic, or reach the IT team, at
        <a href="mailto:{_he(it_email)}" style="color:#C4972A;text-decoration:none;font-weight:600;">{_he(it_email)}</a>.
      </p>
      {_epic_btn_html(epic_id)}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"Epic {label} — {epic_name}"
    msg["From"]    = from_addr
    msg["To"]      = reporter_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [reporter_email])


def send_issue_promoted_to_dev_email(issue: dict, dev_item: dict, assignee_name: str, promoted_by_name: str) -> bool:
    developer_email = EMAIL_CONFIG["developer_email"]
    if not developer_email:
        logger.warning("DEVELOPER_EMAIL not set — skipping promote-dev email")
        return False

    from_addr     = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    site_name     = issue.get("site_name", "Unknown System")
    raw_desc      = issue.get("description", "")
    title         = issue.get("title") or _field_preview(raw_desc, 80)
    item_title    = dev_item.get("title", title)
    item_id       = dev_item.get("id", "")
    item_code     = dev_item.get("dev_item_code", "")
    ticket_number = issue.get("ticket_number") or ""

    def _he(s): return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    ticket_row = f"""
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">TICKET</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-family:monospace;font-weight:700;">{_he(ticket_number)}</td>
        </tr>""" if ticket_number else ""

    assignee_row = f"""
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">ASSIGNED TO</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(assignee_name)}</td>
        </tr>""" if assignee_name else ""

    item_code_display = f'<div style="font-size:11px;color:rgba(255,255,255,.4);margin-top:4px;font-family:monospace;">{_he(item_code)}</div>' if item_code else (
        f'<div style="font-size:11px;color:rgba(255,255,255,.4);margin-top:4px;font-family:monospace;">{_he(item_id[:8])}…</div>' if item_id else ""
    )

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:620px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #C4972A;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">Issue Promoted to Dev Item</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">{_he(site_name)}</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 20px;font-size:15px;line-height:1.7;color:#374151;">
        <strong>{_he(promoted_by_name)}</strong> promoted an issue to a Dev Board item.
      </p>

      <table style="width:100%;border-collapse:collapse;margin-bottom:24px;border-radius:8px;overflow:hidden;">
        {ticket_row}
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">SYSTEM</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(site_name)}</td>
        </tr>
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">REPORTER</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{_he(issue.get('employee_name', ''))}</td>
        </tr>
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">ISSUE</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(title)}</td>
        </tr>
        {assignee_row}
      </table>

      <div style="background:#1a120a;border:1px solid rgba(196,151,42,0.35);border-radius:8px;padding:16px 20px;margin-bottom:24px;">
        <div style="font-size:11px;font-weight:700;color:rgba(196,151,42,0.75);letter-spacing:.06em;text-transform:uppercase;margin-bottom:6px;">Dev Item Created</div>
        <div style="font-size:15px;font-weight:700;color:#C4972A;">{_he(item_title)}</div>
        {item_code_display}
      </div>

      {_ticket_btn_html(issue.get("id"))}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"[Issue → Dev Item] {title} — {site_name}"
    msg["From"]    = from_addr
    msg["To"]      = developer_email
    msg["Reply-To"] = issue.get("email", from_addr)
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [developer_email])


def send_issue_promoted_to_task_email(issue: dict, task: dict, assignee_name: str, promoted_by_name: str) -> bool:
    developer_email = EMAIL_CONFIG["developer_email"]
    if not developer_email:
        logger.warning("DEVELOPER_EMAIL not set — skipping promote-task email")
        return False

    from_addr     = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    site_name     = issue.get("site_name", "Unknown System")
    raw_desc      = issue.get("description", "")
    title         = issue.get("title") or _field_preview(raw_desc, 80)
    task_name     = task.get("task_name", title)
    task_id       = task.get("id", "")
    ticket_number = issue.get("ticket_number") or ""

    def _he(s): return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    ticket_row = f"""
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">TICKET</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-family:monospace;font-weight:700;">{_he(ticket_number)}</td>
        </tr>""" if ticket_number else ""

    assignee_row = f"""
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">ASSIGNED TO</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(assignee_name)}</td>
        </tr>""" if assignee_name else ""

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:620px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #C4972A;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">Issue Promoted to Task</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">{_he(site_name)}</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 20px;font-size:15px;line-height:1.7;color:#374151;">
        <strong>{_he(promoted_by_name)}</strong> promoted an issue to an Admin Task.
      </p>

      <table style="width:100%;border-collapse:collapse;margin-bottom:24px;border-radius:8px;overflow:hidden;">
        {ticket_row}
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">SYSTEM</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(site_name)}</td>
        </tr>
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">REPORTER</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;">{_he(issue.get('employee_name', ''))}</td>
        </tr>
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">ISSUE</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(title)}</td>
        </tr>
        {assignee_row}
      </table>

      <div style="background:#1a120a;border:1px solid rgba(196,151,42,0.35);border-radius:8px;padding:16px 20px;margin-bottom:24px;">
        <div style="font-size:11px;font-weight:700;color:rgba(196,151,42,0.75);letter-spacing:.06em;text-transform:uppercase;margin-bottom:6px;">Task Created</div>
        <div style="font-size:15px;font-weight:700;color:#C4972A;">{_he(task_name)}</div>
        {f'<div style="font-size:11px;color:rgba(255,255,255,.4);margin-top:4px;font-family:monospace;">{_he(task_id[:8])}…</div>' if task_id else ""}
      </div>

      {_ticket_btn_html(issue.get("id"))}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"[Issue → Task] {title} — {site_name}"
    msg["From"]    = from_addr
    msg["To"]      = developer_email
    msg["Reply-To"] = issue.get("email", from_addr)
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [developer_email])


def send_issue_comment_email(issue: dict, comment: str, commenter_name: str, via_email: bool = False) -> bool:
    user_email = issue.get("email", "")
    if not user_email:
        logger.warning("Issue has no reporter email — skipping comment notification")
        return False

    from_addr     = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email      = EMAIL_CONFIG["developer_email"] or from_addr
    site_name     = issue.get("site_name", "Unknown System")
    employee_name = issue.get("employee_name", "")
    raw_desc      = issue.get("description", "")
    title         = issue.get("title") or _field_preview(raw_desc, 80)
    ticket_number = issue.get("ticket_number") or ""

    def _he(s): return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    comment_html = _render_field_html(comment)

    ticket_row = f"""
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">TICKET</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-family:monospace;font-weight:700;">{_he(ticket_number)}</td>
        </tr>""" if ticket_number else ""

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #C4972A;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">New Comment on Your Issue</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">{_he(site_name)}</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{_he(employee_name)}</strong>,</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        <strong>{_he(commenter_name)}</strong> from the IT team has added a comment to your issue report.
      </p>
      {'''<div style="margin-bottom:20px;padding:10px 14px;background:#eff6ff;border:1px solid rgba(37,99,235,.25);border-radius:6px;"><p style="margin:0;font-size:12px;font-weight:700;color:#1d4ed8;">&#9993;&nbsp; Sent via email response</p></div>''' if via_email else ''}

      <table style="width:100%;border-collapse:collapse;margin-bottom:24px;border-radius:8px;overflow:hidden;">
        {ticket_row}
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">SYSTEM</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(site_name)}</td>
        </tr>
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">ISSUE</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(title)}</td>
        </tr>
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;">FROM</td>
          <td style="padding:10px 14px;">{_he(commenter_name)}</td>
        </tr>
      </table>

      <div style="margin-bottom:24px;">
        <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Comment</p>
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-left:4px solid #C4972A;border-radius:0 6px 6px 0;padding:16px 18px;font-size:14px;line-height:1.7;color:#374151;">{comment_html}</div>
      </div>

      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">
        If you have further questions, please reply to this email or contact IT at
        <a href="mailto:{_he(it_email)}" style="color:#C4972A;text-decoration:none;font-weight:600;">{_he(it_email)}</a>.
      </p>
      {_ticket_btn_html(issue.get("id"))}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"New Comment on Your Issue — {site_name}"
    msg["From"]    = from_addr
    msg["To"]      = user_email
    msg["Reply-To"] = it_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [user_email])


def send_comment_notification_email(
    to_email: str,
    to_name: str,
    role_label: str,
    entity_kind: str,
    entity_title: str,
    comment: str,
    commenter_name: str,
    url: str | None = None,
) -> bool:
    """Generic 'new comment' notification for assignees/reporters/participants/
    mentioned users on an issue, dev item, or epic. Shared across all three so
    we're not maintaining three near-identical HTML templates."""
    if not to_email:
        return False

    from_addr = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]

    def _he(s): return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    comment_html = _render_field_html(comment)
    button_html  = ""
    if url:
        button_html = (f'<div style="margin-top:24px;">'
                       f'<a href="{url}" style="display:inline-block;padding:12px 28px;background:#C4972A;'
                       f'color:#0d0a06;text-decoration:none;border-radius:7px;font-size:14px;font-weight:700;'
                       f'letter-spacing:.02em;">View &rarr;</a></div>')

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #C4972A;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">New Comment</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">{_he(entity_title)}</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{_he(to_name)}</strong>,</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        <strong>{_he(commenter_name)}</strong> added a comment on the {_he(entity_kind)} {_he(role_label)}.
      </p>
      <div style="margin-bottom:24px;">
        <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Comment</p>
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-left:4px solid #C4972A;border-radius:0 6px 6px 0;padding:16px 18px;font-size:14px;line-height:1.7;color:#374151;">{comment_html}</div>
      </div>
      {button_html}
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"New comment on {entity_kind} — {entity_title}"
    msg["From"]    = from_addr
    msg["To"]      = to_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [to_email])


def _full_name(record: dict) -> str:
    mi    = record.get("middle_initial", "").strip()
    parts = [record.get("first_name", ""), mi + "." if mi else "", record.get("last_name", "")]
    return " ".join(p for p in parts if p).replace("  ", " ").strip()


def send_password_changed_email(user_record: dict, admin_name: str, changed_at: str) -> bool:
    user_email = user_record.get("email", "")
    if not user_email:
        return False

    from_addr  = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email   = EMAIL_CONFIG["developer_email"] or from_addr
    first_name = user_record.get("first_name", "there")
    username   = user_record.get("username", "")

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #C4972A;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">Password Changed</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">RGMC System Gateway</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{first_name}</strong>,</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        Your RGMC Gateway account password has been <strong>reset by an administrator</strong>.
        Please use your new password the next time you sign in.
      </p>
      <table style="width:100%;border-collapse:collapse;margin-bottom:28px;border-radius:8px;overflow:hidden;">
        <tr style="background:#f8fafc;">
          <td style="padding:11px 16px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;width:140px;border-bottom:1px solid #e2e8f0;">Username</td>
          <td style="padding:11px 16px;font-size:14px;color:#1e293b;border-bottom:1px solid #e2e8f0;font-family:monospace;font-weight:600;">{username}</td>
        </tr>
        <tr>
          <td style="padding:11px 16px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;border-bottom:1px solid #e2e8f0;">Changed By</td>
          <td style="padding:11px 16px;font-size:14px;color:#1e293b;border-bottom:1px solid #e2e8f0;font-weight:600;">{admin_name}</td>
        </tr>
        <tr style="background:#f8fafc;">
          <td style="padding:11px 16px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Date &amp; Time</td>
          <td style="padding:11px 16px;font-size:14px;color:#1e293b;">{changed_at}</td>
        </tr>
      </table>
      <div style="background:#fef9ec;border:1px solid rgba(196,151,42,.3);border-left:4px solid #C4972A;border-radius:0 6px 6px 0;padding:14px 16px;margin-bottom:24px;">
        <p style="margin:0;font-size:13px;color:#374151;line-height:1.6;">
          If you did not expect this change or believe this was done in error, please contact the IT department immediately.
        </p>
      </div>
      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">
        For assistance, contact IT at
        <a href="mailto:{it_email}" style="color:#C4972A;text-decoration:none;font-weight:600;">{it_email}</a>.
      </p>
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = "Your RGMC Gateway Password Has Been Changed"
    msg["From"]    = from_addr
    msg["To"]      = user_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [user_email])


def send_outage_email(outage: dict, admin_emails: list, issue_count: int = 2) -> bool:
    if not admin_emails:
        return False
    if not EMAIL_CONFIG["smtp_user"] or not EMAIL_CONFIG["smtp_password"]:
        logger.warning("SMTP credentials not configured — skipping outage email")
        return False

    from_addr  = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    site_name  = outage.get("site_name", "Unknown System")
    error_code = outage.get("error_code", "Unknown Error")
    notif_num  = outage.get("notification_count", 1)
    triggered  = outage.get("triggered_at") or outage.get("created_at", "")
    outage_status = (outage.get("status") or "open").upper()

    try:
        from datetime import datetime as _dt
        triggered_fmt = _dt.fromisoformat(triggered.replace("Z", "+00:00")).strftime("%b %d, %Y %I:%M %p UTC") if triggered else "—"
    except Exception:
        triggered_fmt = triggered or "—"

    status_badge = {
        "OPEN":    ("background:#fef9c3;color:#854d0e;", "OPEN"),
        "ONGOING": ("background:#fee2e2;color:#7f1d1d;", "ONGOING"),
    }.get(outage_status, ("background:#dcfce7;color:#14532d;", outage_status))

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#7f1d1d 0%,#450a0a 100%);padding:28px 32px;border-bottom:3px solid #ef4444;">
      <div style="display:flex;align-items:center;gap:12px;">
        <div style="font-size:32px;">&#x1F6A8;</div>
        <div>
          <h2 style="margin:0;font-size:22px;color:#fca5a5;font-weight:700;">OUTAGE DETECTED</h2>
          <p style="margin:4px 0 0;color:rgba(255,255,255,.7);font-size:13px;">RGMC System Gateway &mdash; Notification {notif_num} of 2</p>
        </div>
      </div>
    </div>
    <div style="padding:28px 32px;">
      <div style="background:#fef2f2;border:1px solid #fca5a5;border-left:4px solid #ef4444;border-radius:0 6px 6px 0;padding:14px 16px;margin-bottom:24px;">
        <p style="margin:0;font-size:14px;color:#7f1d1d;font-weight:600;">
          Multiple users are reporting the same error on <strong>{site_name}</strong>. This may indicate a system outage.
        </p>
      </div>
      <table style="width:100%;border-collapse:collapse;margin-bottom:24px;border-radius:8px;overflow:hidden;">
        <tr style="background:#f8fafc;">
          <td style="padding:11px 16px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;width:140px;border-bottom:1px solid #e2e8f0;">System</td>
          <td style="padding:11px 16px;font-size:14px;color:#1e293b;border-bottom:1px solid #e2e8f0;font-weight:600;">{site_name}</td>
        </tr>
        <tr>
          <td style="padding:11px 16px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;border-bottom:1px solid #e2e8f0;">Error Code</td>
          <td style="padding:11px 16px;font-size:14px;color:#dc2626;border-bottom:1px solid #e2e8f0;font-family:monospace;font-weight:700;">{error_code}</td>
        </tr>
        <tr style="background:#f8fafc;">
          <td style="padding:11px 16px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;border-bottom:1px solid #e2e8f0;">Reports</td>
          <td style="padding:11px 16px;font-size:14px;color:#1e293b;border-bottom:1px solid #e2e8f0;">{issue_count} issue{'' if issue_count == 1 else 's'} with matching error code</td>
        </tr>
        <tr>
          <td style="padding:11px 16px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;border-bottom:1px solid #e2e8f0;">Detected At</td>
          <td style="padding:11px 16px;font-size:14px;color:#1e293b;border-bottom:1px solid #e2e8f0;">{triggered_fmt}</td>
        </tr>
        <tr style="background:#f8fafc;">
          <td style="padding:11px 16px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Status</td>
          <td style="padding:11px 16px;border-bottom:1px solid #e2e8f0;">
            <span style="display:inline-block;padding:3px 10px;{status_badge[0]}border-radius:20px;font-size:12px;font-weight:700;">{status_badge[1]}</span>
          </td>
        </tr>
      </table>
      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">
        Log in to the <strong>Admin Panel &rarr; Outages</strong> tab to view details and update the outage status.
      </p>
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"[OUTAGE DETECTED] {site_name} — Error: {error_code}"
    msg["From"]    = from_addr
    msg["To"]      = ", ".join(admin_emails)
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, admin_emails)


def send_password_reset_email(user: dict, reset_url: str) -> bool:
    user_email = user.get("email", "")
    if not user_email:
        return False

    from_addr  = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    first_name = user.get("first_name", "there")

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#1a120a 0%,#0f0d08 100%);padding:28px 32px;border-bottom:3px solid #C4972A;">
      <h2 style="margin:0;font-size:22px;color:#C4972A;">Password Reset Request</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">RGMC System Gateway</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{first_name}</strong>,</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        We received a request to reset your RGMC Gateway password. Click the button below to choose a new password.
        This link will expire in <strong>1 hour</strong>.
      </p>
      <div style="text-align:center;margin:32px 0;">
        <a href="{reset_url}" style="display:inline-block;background:#C4972A;color:#080604;padding:14px 32px;border-radius:50px;font-weight:700;font-size:15px;text-decoration:none;letter-spacing:.025em;">
          Reset My Password
        </a>
      </div>
      <p style="margin:0 0 12px;font-size:13px;color:#64748b;line-height:1.7;">
        If the button doesn't work, copy and paste this link into your browser:
      </p>
      <p style="margin:0 0 24px;font-size:12px;color:#94a3b8;word-break:break-all;">{reset_url}</p>
      <p style="margin:0;font-size:13px;color:#64748b;line-height:1.7;">
        If you did not request a password reset, you can safely ignore this email.
        Your password will not be changed.
      </p>
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    subject = "Reset Your RGMC Gateway Password"
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"]    = from_addr
    msg["To"]      = user_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [user_email])


def send_resolution_reminder_email(issue: dict, reminder_number: int) -> bool:
    user_email = issue.get("email", "")
    if not user_email:
        return False

    from_addr     = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email      = EMAIL_CONFIG["developer_email"] or from_addr
    site_name     = issue.get("site_name", "Unknown System")
    employee_name = issue.get("employee_name", "")
    raw_desc      = issue.get("description", "")
    title         = issue.get("title") or _field_preview(raw_desc, 80)
    resolution_notes = (issue.get("resolution_notes") or "").strip()
    resolved_by   = (issue.get("resolved_by") or "").strip()
    ticket_number = issue.get("ticket_number") or ""

    def _he(s): return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    suffix = {1: "st", 2: "nd", 3: "rd"}.get(reminder_number if reminder_number <= 20 else reminder_number % 10, "th")
    ordinal = f"{reminder_number}{suffix}"

    ticket_row = f"""
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">TICKET</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-family:monospace;font-weight:700;">{_he(ticket_number)}</td>
        </tr>""" if ticket_number else ""

    notes_block = ""
    if resolution_notes:
        notes_block = f"""
      <div style="margin-bottom:24px;">
        <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Resolution Provided</p>
        <div style="background:#f0fdf4;border:1px solid rgba(21,128,61,.18);border-left:4px solid #15803d;border-radius:0 6px 6px 0;padding:14px 16px;font-size:14px;line-height:1.6;color:#374151;">{_render_field_html(resolution_notes)}</div>
      </div>"""

    resolver_line = f" by <strong>{_he(resolved_by)}</strong>" if resolved_by else ""

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#78350f 0%,#451a03 100%);padding:28px 32px;border-bottom:3px solid #f59e0b;">
      <h2 style="margin:0;font-size:22px;color:#fde68a;">Reminder: Please Confirm Your Issue Is Resolved</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">{_he(site_name)} &mdash; {ordinal} Reminder</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Hello <strong>{_he(employee_name)}</strong>,</p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        Your issue with <strong>{_he(site_name)}</strong> was marked as resolved{resolver_line}, but we haven't received
        your confirmation yet. If the fix worked on your end, please let us know by clicking the button below.
      </p>

      <table style="width:100%;border-collapse:collapse;margin-bottom:24px;border-radius:8px;overflow:hidden;">
        {ticket_row}
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">SYSTEM</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(site_name)}</td>
        </tr>
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">ISSUE</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(title)}</td>
        </tr>
      </table>

      {notes_block}

      {_confirm_fix_btn_html(issue.get("id"))}

      <p style="margin:20px 0 0;font-size:13px;color:#64748b;line-height:1.7;">
        Still experiencing the issue? Contact IT at
        <a href="mailto:{_he(it_email)}" style="color:#C4972A;text-decoration:none;font-weight:600;">{_he(it_email)}</a>.
        You will continue to receive weekly reminders until your issue is confirmed as resolved.
      </p>
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    suffix_word = {1: "1st", 2: "2nd", 3: "3rd"}.get(reminder_number, f"{reminder_number}th")
    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"Reminder ({suffix_word}): Please Confirm Your Issue Is Resolved — {site_name}"
    msg["From"]    = from_addr
    msg["To"]      = user_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [user_email])


def send_confirm_deadline_reminder_email(issue: dict, deadline, auto_confirm_days: int) -> bool:
    """One-time notice sent ~48 hours before a resolved, unconfirmed issue is
    due to be auto-confirmed, giving the reporter a final respectful chance
    to flag it if the fix didn't actually work."""
    user_email = issue.get("email", "")
    if not user_email:
        return False

    from_addr     = EMAIL_CONFIG["sender_email"] or EMAIL_CONFIG["smtp_user"]
    it_email      = EMAIL_CONFIG["developer_email"] or from_addr
    site_name     = issue.get("site_name", "Unknown System")
    employee_name = issue.get("employee_name", "")
    raw_desc      = issue.get("description", "")
    title         = issue.get("title") or _field_preview(raw_desc, 80)
    resolution_notes = (issue.get("resolution_notes") or "").strip()
    resolved_by   = (issue.get("resolved_by") or "").strip()
    ticket_number = issue.get("ticket_number") or ""
    deadline_date = deadline.strftime("%B %d, %Y")

    def _he(s): return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    ticket_row = f"""
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">TICKET</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-family:monospace;font-weight:700;">{_he(ticket_number)}</td>
        </tr>""" if ticket_number else ""

    notes_block = ""
    if resolution_notes:
        notes_block = f"""
      <div style="margin-bottom:24px;">
        <p style="margin:0 0 8px;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:.06em;">Resolution Provided</p>
        <div style="background:#f0fdf4;border:1px solid rgba(21,128,61,.18);border-left:4px solid #15803d;border-radius:0 6px 6px 0;padding:14px 16px;font-size:14px;line-height:1.6;color:#374151;">{_render_field_html(resolution_notes)}</div>
      </div>"""

    resolver_line = f" by <strong>{_he(resolved_by)}</strong>" if resolved_by else ""

    html = f"""<!DOCTYPE html>
<html>
<body style="font-family:Arial,sans-serif;color:#1e293b;margin:0;padding:0;background:#f8fafc;">
  <div style="max-width:600px;margin:32px auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,.12);">
    <div style="background:linear-gradient(135deg,#78350f 0%,#451a03 100%);padding:28px 32px;border-bottom:3px solid #f59e0b;">
      <h2 style="margin:0;font-size:22px;color:#fde68a;">Action Needed: Confirmation Requested</h2>
      <p style="margin:6px 0 0;color:rgba(255,255,255,.65);font-size:14px;">{_he(site_name)} &mdash; Final Reminder</p>
    </div>
    <div style="padding:28px 32px;">
      <p style="margin:0 0 16px;font-size:15px;">Dear <strong>{_he(employee_name)}</strong>,</p>
      <p style="margin:0 0 20px;font-size:15px;line-height:1.7;color:#374151;">
        We hope this message finds you well. We are writing regarding your issue with <strong>{_he(site_name)}</strong>,
        which was marked as resolved{resolver_line}. As we have not yet received your confirmation, and as per our
        standard policy of automatically confirming resolved tickets after {auto_confirm_days} days of inactivity,
        this ticket is scheduled to be automatically marked as confirmed resolved on
        <strong>{_he(deadline_date)}</strong> if we do not hear from you before then.
      </p>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.7;color:#374151;">
        If everything is working well on your end, there is nothing further you need to do — your ticket will close
        automatically on the date above. However, if you are still experiencing this issue, we kindly ask that you
        let us know beforehand so our team can continue assisting you.
      </p>

      <table style="width:100%;border-collapse:collapse;margin-bottom:24px;border-radius:8px;overflow:hidden;">
        {ticket_row}
        <tr style="background:#f8fafc;">
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;width:140px;border-bottom:1px solid #e2e8f0;">SYSTEM</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(site_name)}</td>
        </tr>
        <tr>
          <td style="padding:10px 14px;font-weight:600;font-size:13px;color:#64748b;border-bottom:1px solid #e2e8f0;">ISSUE</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-weight:600;">{_he(title)}</td>
        </tr>
      </table>

      {notes_block}

      {_confirm_fix_btn_html(issue.get("id"))}

      <p style="margin:20px 0 0;font-size:13px;color:#64748b;line-height:1.7;">
        Should you have any questions or concerns, please don't hesitate to reach out to IT at
        <a href="mailto:{_he(it_email)}" style="color:#C4972A;text-decoration:none;font-weight:600;">{_he(it_email)}</a>.
        Thank you for your patience, and we appreciate the opportunity to be of service.
      </p>
    </div>
    <div style="background:#f1f5f9;padding:14px 32px;font-size:12px;color:#94a3b8;">RGMC Group &mdash; Internal Systems Portal</div>
  </div>
</body>
</html>"""

    msg            = MIMEMultipart("alternative")
    msg["Subject"] = f"Action Needed: Your Ticket Will Be Auto-Confirmed on {deadline_date} — {site_name}"
    msg["From"]    = from_addr
    msg["To"]      = user_email
    msg.attach(MIMEText(html, "html"))
    return _smtp_send(msg, [user_email])
