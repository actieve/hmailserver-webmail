"use strict";

const express = require("express");
const session = require("express-session");
const bodyParser = require("body-parser");
const { ImapFlow } = require("imapflow");
const nodemailer = require("nodemailer");
const { simpleParser } = require("mailparser");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

// ─── Middleware ───────────────────────────────────────────────────────────────
app.use(bodyParser.json({ limit: "20mb" }));
app.use(bodyParser.urlencoded({ extended: true, limit: "20mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use(session({
    secret: "hmail-webroot-secret-2024",
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 8 * 60 * 60 * 1000 } // 8 hours
}));

// ─── Auth guard ──────────────────────────────────────────────────────────────
function requireAuth(req, res, next) {
    if (!req.session.user) return res.status(401).json({ error: "Not authenticated" });
    next();
}

// ─── IMAP helper ─────────────────────────────────────────────────────────────
async function getImapClient(user) {
    const client = new ImapFlow({
        host: user.imapHost || "localhost",
        port: user.imapPort || 143,
        secure: user.imapSecure || false,
        auth: { user: user.email, pass: user.password },
        logger: false,
        tls: { rejectUnauthorized: false }
    });
    await client.connect();
    return client;
}

// ─── Routes ───────────────────────────────────────────────────────────────────

// POST /api/login
app.post("/api/login", async (req, res) => {
    const { email, password, imapHost, imapPort, imapSecure, smtpHost, smtpPort } = req.body;
    if (!email || !password) return res.status(400).json({ error: "Email and password required" });

    const user = {
        email,
        password,
        imapHost: imapHost || "localhost",
        imapPort: parseInt(imapPort) || 143,
        imapSecure: imapSecure === true || imapSecure === "true",
        smtpHost: smtpHost || "localhost",
        smtpPort: parseInt(smtpPort) || 587
    };

    try {
        const client = await getImapClient(user);
        await client.logout();
        req.session.user = user;
        res.json({ ok: true, email });
    } catch (err) {
        res.status(401).json({ error: "Login failed: " + err.message });
    }
});

// POST /api/logout
app.post("/api/logout", (req, res) => {
    req.session.destroy();
    res.json({ ok: true });
});

// GET /api/me
app.get("/api/me", requireAuth, (req, res) => {
    res.json({ email: req.session.user.email });
});

// GET /api/folders
app.get("/api/folders", requireAuth, async (req, res) => {
    let client;
    try {
        client = await getImapClient(req.session.user);
        const list = await client.list();
        const folders = list.map(f => ({
            path: f.path,
            name: f.name,
            delimiter: f.delimiter,
            flags: [...(f.flags || [])],
            specialUse: f.specialUse || null
        }));
        res.json({ folders });
    } catch (err) {
        res.status(500).json({ error: err.message });
    } finally {
        if (client) await client.logout().catch(() => {});
    }
});

// GET /api/folder-status?folder=INBOX
app.get("/api/folder-status", requireAuth, async (req, res) => {
    const folder = req.query.folder || "INBOX";
    let client;
    try {
        client = await getImapClient(req.session.user);
        const status = await client.status(folder, { messages: true, unseen: true, recent: true });
        res.json(status);
    } catch (err) {
        res.status(500).json({ error: err.message });
    } finally {
        if (client) await client.logout().catch(() => {});
    }
});

// GET /api/messages?folder=INBOX&page=1&pageSize=50
app.get("/api/messages", requireAuth, async (req, res) => {
    const folder = req.query.folder || "INBOX";
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const pageSize = Math.min(100, parseInt(req.query.pageSize) || 50);
    let client;
    try {
        client = await getImapClient(req.session.user);
        const mailbox = await client.mailboxOpen(folder, { readOnly: true });
        const total = mailbox.exists;
        if (total === 0) {
            await client.mailboxClose();
            return res.json({ messages: [], total: 0, page, pageSize });
        }

        // Newest first: calculate seq range
        const end = Math.max(1, total - (page - 1) * pageSize);
        const start = Math.max(1, end - pageSize + 1);

        const messages = [];
        for await (const msg of client.fetch(`${start}:${end}`, {
            uid: true, flags: true, envelope: true, bodyStructure: true
        })) {
            const env = msg.envelope || {};
            messages.push({
                uid: msg.uid,
                seq: msg.seq,
                flags: [...(msg.flags || [])],
                seen: msg.flags ? msg.flags.has("\\Seen") : false,
                flagged: msg.flags ? msg.flags.has("\\Flagged") : false,
                date: env.date || null,
                subject: env.subject || "(no subject)",
                from: env.from ? env.from.map(a => ({ name: a.name, address: a.address })) : [],
                to: env.to ? env.to.map(a => ({ name: a.name, address: a.address })) : [],
                cc: env.cc ? env.cc.map(a => ({ name: a.name, address: a.address })) : [],
                hasAttachment: hasAttachmentInStructure(msg.bodyStructure)
            });
        }

        messages.reverse();
        await client.mailboxClose();
        res.json({ messages, total, page, pageSize });
    } catch (err) {
        res.status(500).json({ error: err.message });
    } finally {
        if (client) await client.logout().catch(() => {});
    }
});

// GET /api/message/:uid?folder=INBOX
app.get("/api/message/:uid", requireAuth, async (req, res) => {
    const folder = req.query.folder || "INBOX";
    const uid = parseInt(req.params.uid);
    let client;
    try {
        client = await getImapClient(req.session.user);
        await client.mailboxOpen(folder);

        // Mark as seen
        await client.messageFlagsAdd(uid, ["\\Seen"], { uid: true });

        // Fetch full message
        const msg = await client.fetchOne(uid, { source: true }, { uid: true });
        if (!msg) return res.status(404).json({ error: "Message not found" });

        const parsed = await simpleParser(msg.source);
        const attachments = (parsed.attachments || []).map(att => ({
            filename: att.filename || "attachment",
            contentType: att.contentType,
            size: att.size,
            contentId: att.contentId || null,
            encoding: "base64",
            data: att.content ? att.content.toString("base64") : null
        }));

        res.json({
            uid,
            subject: parsed.subject || "(no subject)",
            from: parsed.from ? parsed.from.value : [],
            to: parsed.to ? parsed.to.value : [],
            cc: parsed.cc ? parsed.cc.value : [],
            bcc: parsed.bcc ? parsed.bcc.value : [],
            date: parsed.date || null,
            html: parsed.html || null,
            text: parsed.text || null,
            attachments
        });

        await client.mailboxClose();
    } catch (err) {
        res.status(500).json({ error: err.message });
    } finally {
        if (client) await client.logout().catch(() => {});
    }
});

// PATCH /api/message/:uid/flags?folder=INBOX  body: { seen, flagged }
app.patch("/api/message/:uid/flags", requireAuth, async (req, res) => {
    const folder = req.query.folder || "INBOX";
    const uid = parseInt(req.params.uid);
    const { seen, flagged } = req.body;
    let client;
    try {
        client = await getImapClient(req.session.user);
        await client.mailboxOpen(folder);
        if (seen === true)  await client.messageFlagsAdd(uid, ["\\Seen"], { uid: true });
        if (seen === false) await client.messageFlagsRemove(uid, ["\\Seen"], { uid: true });
        if (flagged === true)  await client.messageFlagsAdd(uid, ["\\Flagged"], { uid: true });
        if (flagged === false) await client.messageFlagsRemove(uid, ["\\Flagged"], { uid: true });
        await client.mailboxClose();
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    } finally {
        if (client) await client.logout().catch(() => {});
    }
});

// DELETE /api/message/:uid?folder=INBOX  (moves to Trash or expunges)
app.delete("/api/message/:uid", requireAuth, async (req, res) => {
    const folder = req.query.folder || "INBOX";
    const uid = parseInt(req.params.uid);
    const permanent = req.query.permanent === "true";
    let client;
    try {
        client = await getImapClient(req.session.user);
        await client.mailboxOpen(folder);

        if (permanent) {
            await client.messageDelete(uid, { uid: true });
        } else {
            // Try to move to Trash
            const folders = await client.list();
            const trash = folders.find(f =>
                f.specialUse === "\\Trash" ||
                /^(trash|deleted items|deleted messages)$/i.test(f.name)
            );
            if (trash && trash.path !== folder) {
                await client.messageMove(uid, trash.path, { uid: true });
            } else {
                await client.messageDelete(uid, { uid: true });
            }
        }

        await client.mailboxClose();
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    } finally {
        if (client) await client.logout().catch(() => {});
    }
});

// POST /api/message/move?folder=INBOX  body: { uid, destination }
app.post("/api/message/move", requireAuth, async (req, res) => {
    const { uid, folder, destination } = req.body;
    let client;
    try {
        client = await getImapClient(req.session.user);
        await client.mailboxOpen(folder || "INBOX");
        await client.messageMove(parseInt(uid), destination, { uid: true });
        await client.mailboxClose();
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    } finally {
        if (client) await client.logout().catch(() => {});
    }
});

// GET /api/search?folder=INBOX&q=hello
app.get("/api/search", requireAuth, async (req, res) => {
    const folder = req.query.folder || "INBOX";
    const q = (req.query.q || "").trim();
    if (!q) return res.json({ uids: [] });
    let client;
    try {
        client = await getImapClient(req.session.user);
        await client.mailboxOpen(folder, { readOnly: true });
        const uids = await client.search({ text: q }, { uid: true });

        // Fetch envelope info for matched UIDs
        const messages = [];
        if (uids.length > 0) {
            const uidSet = uids.slice(0, 200).join(",");
            for await (const msg of client.fetch(uidSet, {
                uid: true, flags: true, envelope: true
            }, { uid: true })) {
                const env = msg.envelope || {};
                messages.push({
                    uid: msg.uid,
                    flags: [...(msg.flags || [])],
                    seen: msg.flags ? msg.flags.has("\\Seen") : false,
                    flagged: msg.flags ? msg.flags.has("\\Flagged") : false,
                    date: env.date || null,
                    subject: env.subject || "(no subject)",
                    from: env.from ? env.from.map(a => ({ name: a.name, address: a.address })) : [],
                    to: env.to ? env.to.map(a => ({ name: a.name, address: a.address })) : []
                });
            }
            messages.sort((a, b) => new Date(b.date) - new Date(a.date));
        }

        await client.mailboxClose();
        res.json({ messages, total: messages.length });
    } catch (err) {
        res.status(500).json({ error: err.message });
    } finally {
        if (client) await client.logout().catch(() => {});
    }
});

// POST /api/send
app.post("/api/send", requireAuth, async (req, res) => {
    const { to, cc, bcc, subject, html, text, replyToMsgId, attachments } = req.body;
    const user = req.session.user;

    try {
        const transport = nodemailer.createTransport({
            host: user.smtpHost || "localhost",
            port: user.smtpPort || 587,
            secure: false,
            auth: { user: user.email, pass: user.password },
            tls: { rejectUnauthorized: false }
        });

        const mailOptions = {
            from: user.email,
            to, cc, bcc, subject,
            html: html || undefined,
            text: text || undefined,
            inReplyTo: replyToMsgId || undefined,
            attachments: (attachments || []).map(a => ({
                filename: a.filename,
                content: a.data,
                encoding: "base64",
                contentType: a.contentType
            }))
        };

        await transport.sendMail(mailOptions);

        // Save to Sent folder via IMAP APPEND
        try {
            const client = await getImapClient(user);
            const folderList = await client.list();
            const sentFolder = folderList.find(f =>
                f.specialUse === "\\Sent" ||
                /^(sent|sent items|sent messages)$/i.test(f.name)
            );
            if (sentFolder) {
                const raw = buildRawMessage(mailOptions);
                await client.append(sentFolder.path, raw, ["\\Seen"]);
            }
            await client.logout();
        } catch (_) { /* non-fatal */ }

        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST /api/folder  body: { name, parent }
app.post("/api/folder", requireAuth, async (req, res) => {
    const { name, parent } = req.body;
    const fullPath = parent ? `${parent}.${name}` : name;
    let client;
    try {
        client = await getImapClient(req.session.user);
        await client.mailboxCreate(fullPath);
        res.json({ ok: true, path: fullPath });
    } catch (err) {
        res.status(500).json({ error: err.message });
    } finally {
        if (client) await client.logout().catch(() => {});
    }
});

// DELETE /api/folder  body: { path }
app.delete("/api/folder", requireAuth, async (req, res) => {
    const { path: folderPath } = req.body;
    let client;
    try {
        client = await getImapClient(req.session.user);
        await client.mailboxDelete(folderPath);
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    } finally {
        if (client) await client.logout().catch(() => {});
    }
});

// ─── Helpers ──────────────────────────────────────────────────────────────────
function hasAttachmentInStructure(structure) {
    if (!structure) return false;
    if (structure.disposition === "attachment") return true;
    if (structure.childNodes) {
        for (const child of structure.childNodes) {
            if (hasAttachmentInStructure(child)) return true;
        }
    }
    return false;
}

function buildRawMessage(opts) {
    const lines = [];
    lines.push(`From: ${opts.from}`);
    if (opts.to) lines.push(`To: ${[].concat(opts.to).join(", ")}`);
    if (opts.cc) lines.push(`Cc: ${[].concat(opts.cc).join(", ")}`);
    if (opts.subject) lines.push(`Subject: ${opts.subject}`);
    lines.push(`Date: ${new Date().toUTCString()}`);
    lines.push(`MIME-Version: 1.0`);
    lines.push(`Content-Type: text/html; charset=utf-8`);
    lines.push(``);
    lines.push(opts.html || opts.text || "");
    return lines.join("\r\n");
}

// ─── Fallback to SPA ─────────────────────────────────────────────────────────
app.get("*", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
    console.log(`HMail WebRoot running on http://localhost:${PORT}`);
});
