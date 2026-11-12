# Kamna Traders ERP — Production Maintenance Mode Operational Guide

This document is the official operational and disaster-recovery manual for the **Reversible Full-Website Maintenance Mode** on the Kamna Traders ERP production system (Hostinger VPS / Ubuntu 24.04).

---

## 1. Architecture Overview

Maintenance Mode uses the **existing production Nginx reverse proxy** as the single edge barrier, paired with an authorized, private web-based management interface.

```
Public Internet (Users) 
    │
    ▼
[ Nginx (Ports 80 & 443) ]
    │
    ├── Is URI the secret control path? (/maintenance-control/kt-ops-7f9c2e84b1d6a503x8q4m2v9)
    │       └── YES ──► Proxy pass to Next.js (Admin Auth Required)
    │
    ├── Is maintenance.flag present?
    │       ├── YES ──► Returns HTTP 503 + Serves /var/www/kamna-maintenance/maintenance.html
    │       └── NO  ──► Proxy pass to http://127.0.0.1:3000 (Normal ERP Traffic)
    │
========================================================================================
Loopback / Internal (Unaffected & Continuous)
========================================================================================
    ├── Crontab (DCR Auto-Sync & Payments) ──► Direct HTTP to http://localhost:3000/api/cron/*
    ├── PM2 Process 'kamna' (Next.js)      ──► Running continuously on port 3000
    ├── In-process Schedulers              ──► 15-min Post Dispatch Sync & 7 PM E-Invoice sync
    ├── Outbound Integrations              ──► Direct TCP to Zoho APIs, Supabase & AiSensy
    └── Internal Health Checks             ──► Direct HTTP to http://localhost:3000/api/health
```

---

## 2. Private Web Control Interface

Authorized administrators can view live status and switch maintenance mode between NORMAL and MAINTENANCE mode from the browser:

- **Exact URL:**  
  `https://kamnatraders.com/maintenance-control/kt-ops-7f9c2e84b1d6a503x8q4m2v9`
- **Security Safeguards:**
  1. **Strict Path Restriction:** Accessing `/maintenance-control` without the secret token immediately produces **HTTP 404 Not Found**.
  2. **Admin Authentication:** The page requires an active staff session with `role === 'ADMIN'`. Unauthenticated visitors must verify with their authorized Admin Mobile Number & Staff PIN directly on the page.
  3. **Rate Limiting:** Failed authentication attempts are limited to 5 attempts per 15 minutes per IP.
  4. **CSRF Protection:** State-changing operations strictly use authenticated POST requests with origin validation.
  5. **Audit Logging:** Every state change is recorded in PostgreSQL (`prisma.auditLog`) with operator identity, previous state, new state, IP address, and timestamp.

---

## 3. Quick CLI Command Reference (SSH)

You can also control maintenance mode via shell on the VPS:

### Enable Maintenance Mode
```bash
./maintenance-mode.sh on
```
*Result:* Website immediately returns HTTP 503 with the simplified maintenance page to all public visitors.

### Check Status
```bash
./maintenance-mode.sh status
```
*Result:* Displays current maintenance state, activation timestamp, Nginx snippet presence, PM2 process status, and internal backend health.

### Disable Maintenance Mode (Restore Normal Site)
```bash
./maintenance-mode.sh off
```
*Result:* Website immediately resumes normal operation. All pages, APIs, and sessions function as before.

---

## 4. Simplified Maintenance Page

The maintenance page is a minimal, self-contained static HTML file (`public/maintenance.html` & `deploy/nginx/maintenance.html`):

- **Retained Elements:**
  1. Embedded vector Kamna Traders SVG logo (`#1A2766` Deep Navy and `#AE1B1E` Ruby Red).
  2. Heading: `KAMNA TRADERS`.
  3. Subtitle: `ERP SYSTEM`.
  4. Badge: `Temporarily Unavailable` with subtle pulsing indicator.
- **Removed Elements:**
  - Message boxes, paragraphs, and footer text have been completely eliminated for a clean, professional aesthetic.
- **Headers:** Returned with HTTP 503, `Retry-After: 300`, and `Cache-Control: no-store, no-cache, must-revalidate`.

---

## 5. Independent Emergency Rollback (SSH)

If the web interface or session cookies are ever unavailable, you can restore the website with a **single command**:

```bash
sudo rm -f /var/www/kamna-maintenance/maintenance.flag
```

The moment this file is removed, Nginx stops intercepting requests and immediately routes all public traffic back to the ERP. No process restarts or configuration reloads are needed.
