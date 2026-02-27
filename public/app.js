"use strict";

// ═══════════════════════════════════════════
//  HMail Webmail — Frontend Application
// ═══════════════════════════════════════════

const api = {
    async call(method, url, body) {
        const opts = { method, headers: { "Content-Type": "application/json" } };
        if (body !== undefined) opts.body = JSON.stringify(body);
        const res = await fetch(url, opts);
        return res.json();
    },
    get: (url) => api.call("GET", url),
    post: (url, body) => api.call("POST", url, body),
    patch: (url, body) => api.call("PATCH", url, body),
    delete: (url, body) => api.call("DELETE", url, body)
};

// ─── State ───────────────────────────────────────────────────────────────────
const state = {
    folders: [],
    currentFolder: "INBOX",
    messages: [],
    total: 0,
    page: 1,
    pageSize: 50,
    selectedUids: new Set(),
    openMessage: null,
    composeMode: null,  // null | 'new' | 'reply' | 'replyall' | 'forward'
    attachments: [],    // staged for compose
    searchMode: false
};

// ─── Toast ───────────────────────────────────────────────────────────────────
function toast(msg, type = "info", duration = 3500) {
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    const icon = type === "success" ? "fa-check-circle" : type === "error" ? "fa-circle-xmark" : "fa-circle-info";
    el.innerHTML = `<i class="fa ${icon}"></i><span>${msg}</span>`;
    document.getElementById("ToastContainer").appendChild(el);
    setTimeout(() => el.remove(), duration);
}

// ─── Loader helper ───────────────────────────────────────────────────────────
function setLoader(show) {
    document.getElementById("MsgListLoader").style.display = show ? "flex" : "none";
    document.getElementById("MsgList").style.display = show ? "none" : "";
}

// ─── Auth ────────────────────────────────────────────────────────────────────
async function checkSession() {
    const data = await api.get("/api/me").catch(() => null);
    if (data && data.email) showApp(data.email);
    else showLogin();
}

function showLogin() {
    document.getElementById("LoginScreen").style.display = "";
    document.getElementById("AppShell").style.display = "none";
}

function showApp(email) {
    document.getElementById("LoginScreen").style.display = "none";
    document.getElementById("AppShell").style.display = "grid";
    document.getElementById("TopbarEmail").textContent = email;
    loadFolders();
}

document.getElementById("LoginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("LoginBtn");
    const errEl = document.getElementById("LoginError");
    errEl.style.display = "none";
    btn.disabled = true;
    btn.innerHTML = '<i class="fa fa-spinner fa-spin"></i> Signing in…';

    const data = await api.post("/api/login", {
        email: document.getElementById("LoginEmail").value.trim(),
        password: document.getElementById("LoginPassword").value,
        imapHost: document.getElementById("ImapHost").value.trim(),
        imapPort: document.getElementById("ImapPort").value,
        imapSecure: document.getElementById("ImapSecure").checked,
        smtpHost: document.getElementById("SmtpHost").value.trim(),
        smtpPort: document.getElementById("SmtpPort").value
    });

    btn.disabled = false;
    btn.innerHTML = '<i class="fa fa-sign-in-alt"></i> Sign In';

    if (data.error) {
        errEl.textContent = data.error;
        errEl.style.display = "";
    } else {
        showApp(data.email);
    }
});

document.getElementById("LogoutBtn").addEventListener("click", async () => {
    await api.post("/api/logout");
    showLogin();
});

// ─── Sidebar toggle ──────────────────────────────────────────────────────────
document.getElementById("SidebarToggle").addEventListener("click", () => {
    document.getElementById("Sidebar").classList.toggle("collapsed");
});

// ─── Folders ─────────────────────────────────────────────────────────────────
const FOLDER_ICONS = {
    "\\Inbox":   "fa-inbox",
    "\\Sent":    "fa-paper-plane",
    "\\Drafts":  "fa-file-lines",
    "\\Trash":   "fa-trash",
    "\\Junk":    "fa-ban",
    "\\Spam":    "fa-ban",
    "\\Archive": "fa-box-archive",
    "\\Flagged": "fa-flag"
};

function folderIcon(f) {
    if (f.specialUse && FOLDER_ICONS[f.specialUse]) return FOLDER_ICONS[f.specialUse];
    const n = f.name.toLowerCase();
    if (n === "inbox")   return "fa-inbox";
    if (n.includes("sent"))   return "fa-paper-plane";
    if (n.includes("draft"))  return "fa-file-lines";
    if (n.includes("trash") || n.includes("deleted")) return "fa-trash";
    if (n.includes("junk") || n.includes("spam"))     return "fa-ban";
    if (n.includes("archive")) return "fa-box-archive";
    return "fa-folder";
}

async function loadFolders() {
    const data = await api.get("/api/folders");
    if (data.error) { toast(data.error, "error"); return; }
    state.folders = data.folders;
    renderFolderTree();
    loadMessages("INBOX", 1);
}

function renderFolderTree() {
    const tree = document.getElementById("FolderTree");
    tree.innerHTML = "";
    state.folders.forEach(f => {
        const el = document.createElement("div");
        el.className = "folder-item" + (f.path === state.currentFolder ? " active" : "");
        el.dataset.path = f.path;
        const depth = f.path.split(f.delimiter || ".").length - 1;
        el.style.paddingLeft = (12 + depth * 14) + "px";
        el.innerHTML = `<i class="fa ${folderIcon(f)}"></i><span class="folder-name">${f.name}</span>`;
        el.addEventListener("click", () => loadMessages(f.path, 1));
        el.addEventListener("contextmenu", (e) => showFolderContextMenu(e, f));
        tree.appendChild(el);
    });
}

function setActiveFolder(path) {
    state.currentFolder = path;
    document.querySelectorAll(".folder-item").forEach(el => el.classList.toggle("active", el.dataset.path === path));
    const f = state.folders.find(x => x.path === path);
    document.getElementById("FolderTitle").textContent = f ? f.name : path;
}

// ─── Messages ────────────────────────────────────────────────────────────────
async function loadMessages(folder, page) {
    setLoader(true);
    setActiveFolder(folder);
    state.selectedUids.clear();
    document.getElementById("SelectAll").checked = false;
    state.page = page;
    state.searchMode = false;

    const data = await api.get(`/api/messages?folder=${encodeURIComponent(folder)}&page=${page}&pageSize=${state.pageSize}`);
    setLoader(false);
    if (data.error) { toast(data.error, "error"); return; }

    state.messages = data.messages;
    state.total = data.total;
    renderMessageList(data.messages);
    updatePagination();
}

async function loadSearch(q) {
    setLoader(true);
    state.selectedUids.clear();
    state.searchMode = true;
    document.getElementById("FolderTitle").textContent = `Search: "${q}"`;

    const data = await api.get(`/api/search?folder=${encodeURIComponent(state.currentFolder)}&q=${encodeURIComponent(q)}`);
    setLoader(false);
    if (data.error) { toast(data.error, "error"); return; }

    state.messages = data.messages;
    state.total = data.total;
    renderMessageList(data.messages);
    document.getElementById("PageInfo").textContent = `${data.total} result(s)`;
    document.getElementById("PrevPage").style.display = "none";
    document.getElementById("NextPage").style.display = "none";
}

function renderMessageList(messages) {
    const list = document.getElementById("MsgList");
    list.innerHTML = "";
    if (messages.length === 0) {
        list.innerHTML = '<div style="text-align:center;padding:32px;color:#aaa;font-size:13px;">No messages</div>';
        return;
    }
    messages.forEach(msg => {
        const el = document.createElement("div");
        el.className = "msg-item" + (msg.seen ? "" : " unread") + (msg.flagged ? " flagged" : "");
        el.dataset.uid = msg.uid;

        const from = msg.from && msg.from.length ? (msg.from[0].name || msg.from[0].address || "") : "";
        const date = msg.date ? formatDate(new Date(msg.date)) : "";
        const subject = msg.subject || "(no subject)";

        el.innerHTML = `
            <div class="msg-item-check"><input type="checkbox" class="msg-check" data-uid="${msg.uid}" /></div>
            <div class="msg-item-from">${esc(from)}</div>
            <div class="msg-item-date">${date}${msg.hasAttachment ? ' <i class="fa fa-paperclip attach-icon"></i>' : ''}</div>
            <div class="msg-item-subject">${esc(subject)}</div>
            ${msg.flagged ? '<i class="fa fa-flag flag-icon"></i>' : ''}
        `;

        el.addEventListener("click", (e) => {
            if (e.target.type === "checkbox") return;
            openMessage(msg.uid);
        });
        el.addEventListener("contextmenu", (e) => showMsgContextMenu(e, msg));

        el.querySelector(".msg-check").addEventListener("change", (e) => {
            if (e.target.checked) state.selectedUids.add(msg.uid);
            else state.selectedUids.delete(msg.uid);
            el.classList.toggle("selected", e.target.checked);
        });

        list.appendChild(el);
    });
}

function updatePagination() {
    const total = state.total;
    const start = (state.page - 1) * state.pageSize + 1;
    const end = Math.min(state.page * state.pageSize, total);
    document.getElementById("PageInfo").textContent = total > 0 ? `${start}–${end} of ${total}` : "0";
    document.getElementById("PrevPage").style.display = state.page > 1 ? "" : "none";
    document.getElementById("NextPage").style.display = end < total ? "" : "none";
}

document.getElementById("PrevPage").addEventListener("click", () => {
    if (state.page > 1) loadMessages(state.currentFolder, state.page - 1);
});
document.getElementById("NextPage").addEventListener("click", () => {
    if (state.page * state.pageSize < state.total) loadMessages(state.currentFolder, state.page + 1);
});

document.getElementById("RefreshBtn").addEventListener("click", () => {
    loadMessages(state.currentFolder, state.page);
});

// ─── Search ──────────────────────────────────────────────────────────────────
document.getElementById("SearchBtn").addEventListener("click", doSearch);
document.getElementById("SearchInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") doSearch();
});
function doSearch() {
    const q = document.getElementById("SearchInput").value.trim();
    if (q) loadSearch(q);
    else loadMessages(state.currentFolder, 1);
}

// ─── Open message ─────────────────────────────────────────────────────────────
async function openMessage(uid) {
    // Highlight in list
    document.querySelectorAll(".msg-item").forEach(el => el.classList.toggle("active", parseInt(el.dataset.uid) === uid));

    showReadPane();
    document.getElementById("DetailSubject").textContent = "Loading…";

    const data = await api.get(`/api/message/${uid}?folder=${encodeURIComponent(state.currentFolder)}`);
    if (data.error) { toast(data.error, "error"); return; }

    state.openMessage = { ...data, uid };

    // Mark as seen in local state
    const local = state.messages.find(m => m.uid === uid);
    if (local) { local.seen = true; document.querySelector(`.msg-item[data-uid="${uid}"]`)?.classList.remove("unread"); }

    document.getElementById("DetailSubject").textContent = data.subject;
    document.getElementById("DetailFrom").innerHTML = formatAddresses(data.from);
    document.getElementById("DetailTo").innerHTML = formatAddresses(data.to);
    document.getElementById("DetailDate").textContent = data.date ? new Date(data.date).toLocaleString() : "";

    const ccRow = document.getElementById("DetailCcRow");
    if (data.cc && data.cc.length) {
        document.getElementById("DetailCc").innerHTML = formatAddresses(data.cc);
        ccRow.style.display = "";
    } else ccRow.style.display = "none";

    // Attachments
    const attBar = document.getElementById("DetailAttachments");
    if (data.attachments && data.attachments.length) {
        attBar.style.display = "";
        attBar.innerHTML = data.attachments.map((a, i) =>
            `<div class="attach-chip" data-idx="${i}"><i class="fa fa-paperclip"></i>${esc(a.filename)} (${formatSize(a.size)})</div>`
        ).join("");
        attBar.querySelectorAll(".attach-chip").forEach(chip => {
            chip.addEventListener("click", () => {
                const att = data.attachments[parseInt(chip.dataset.idx)];
                downloadAttachment(att);
            });
        });
    } else attBar.style.display = "none";

    // Body
    const frame = document.getElementById("DetailBodyFrame");
    const body = data.html || `<pre style="font-family:sans-serif;white-space:pre-wrap">${esc(data.text || "")}</pre>`;
    frame.srcdoc = `<!DOCTYPE html><html><head><base target="_blank"><style>body{font-family:'Segoe UI',sans-serif;font-size:14px;padding:16px;margin:0}img{max-width:100%}</style></head><body>${body}</body></html>`;
}

// ─── Reply / Forward ─────────────────────────────────────────────────────────
document.getElementById("ReplyBtn").addEventListener("click", () => startCompose("reply"));
document.getElementById("ReplyAllBtn").addEventListener("click", () => startCompose("replyall"));
document.getElementById("ForwardBtn").addEventListener("click", () => startCompose("forward"));

function startCompose(mode, prefill) {
    state.composeMode = mode;
    state.attachments = [];
    document.getElementById("AttachList").innerHTML = "";
    document.getElementById("ComposeAttach").value = "";

    const msg = prefill || state.openMessage;
    let to = "", cc = "", subject = "", body = "";

    if (mode === "reply" && msg) {
        to = formatAddressesPlain(msg.from);
        subject = msg.subject?.startsWith("Re:") ? msg.subject : "Re: " + (msg.subject || "");
        body = buildQuote(msg);
    } else if (mode === "replyall" && msg) {
        to = formatAddressesPlain(msg.from);
        cc = formatAddressesPlain([...(msg.to || []), ...(msg.cc || [])]);
        subject = msg.subject?.startsWith("Re:") ? msg.subject : "Re: " + (msg.subject || "");
        body = buildQuote(msg);
    } else if (mode === "forward" && msg) {
        subject = msg.subject?.startsWith("Fwd:") ? msg.subject : "Fwd: " + (msg.subject || "");
        body = buildQuote(msg);
    }

    document.getElementById("ComposeTo").value = to;
    document.getElementById("ComposeCc").value = cc;
    document.getElementById("ComposeBcc").value = "";
    document.getElementById("ComposeSubject").value = subject;
    document.getElementById("ComposeBody").innerHTML = body;
    document.getElementById("ComposeStatus").textContent = "";

    const titles = { new: "New Message", reply: "Reply", replyall: "Reply All", forward: "Forward" };
    document.getElementById("ComposePaneTitle").textContent = titles[mode] || "Compose";

    showComposePane();
}

function buildQuote(msg) {
    const dateStr = msg.date ? new Date(msg.date).toLocaleString() : "";
    const fromStr = formatAddressesPlain(msg.from);
    const content = (msg.html || "").trim() || `<pre>${esc(msg.text || "")}</pre>`;
    return `<br/><br/><div style="border-left:3px solid #ccc;padding-left:12px;color:#555;margin-top:8px">
        <p><strong>From:</strong> ${esc(fromStr)}<br/><strong>Sent:</strong> ${dateStr}</p>
        ${content}
    </div>`;
}

document.getElementById("ComposeBtn").addEventListener("click", () => startCompose("new"));
document.getElementById("CloseCamposeBtn").addEventListener("click", closeComposePane);
document.getElementById("DiscardBtn").addEventListener("click", closeComposePane);

// ─── Send ─────────────────────────────────────────────────────────────────────
document.getElementById("SendBtn").addEventListener("click", sendMail);
document.getElementById("SaveDraftBtn").addEventListener("click", () => saveDraft());

async function sendMail() {
    const to = document.getElementById("ComposeTo").value.trim();
    if (!to) { toast("Please enter a recipient.", "error"); return; }

    const btn = document.getElementById("SendBtn");
    const status = document.getElementById("ComposeStatus");
    btn.disabled = true;
    status.textContent = "Sending…";

    const data = await api.post("/api/send", {
        to,
        cc: document.getElementById("ComposeCc").value.trim() || undefined,
        bcc: document.getElementById("ComposeBcc").value.trim() || undefined,
        subject: document.getElementById("ComposeSubject").value.trim(),
        html: document.getElementById("ComposeBody").innerHTML,
        replyToMsgId: state.openMessage ? state.openMessage.uid : undefined,
        attachments: state.attachments
    });

    btn.disabled = false;
    if (data.error) {
        status.textContent = "Failed: " + data.error;
        toast("Send failed: " + data.error, "error");
    } else {
        toast("Message sent.", "success");
        closeComposePane();
    }
}

async function saveDraft() {
    toast("Draft saving is not yet supported by this server.", "info");
}

// Attachments
document.getElementById("ComposeAttach").addEventListener("change", (e) => {
    const files = e.target.files;
    const list = document.getElementById("AttachList");
    for (const file of files) {
        const reader = new FileReader();
        reader.onload = (ev) => {
            const base64 = ev.target.result.split(",")[1];
            state.attachments.push({ filename: file.name, contentType: file.type, data: base64 });
            const chip = document.createElement("div");
            chip.className = "attach-chip";
            chip.innerHTML = `<i class="fa fa-paperclip"></i>${esc(file.name)}`;
            list.appendChild(chip);
        };
        reader.readAsDataURL(file);
    }
});

// Compose formatting
document.querySelectorAll(".compose-format-btn").forEach(btn => {
    btn.addEventListener("click", () => {
        document.getElementById("ComposeBody").focus();
        document.execCommand(btn.dataset.cmd, false, null);
    });
});
document.getElementById("ComposeFont").addEventListener("change", (e) => {
    document.getElementById("ComposeBody").focus();
    document.execCommand("fontSize", false, e.target.value);
});

// ─── Delete / flag message buttons ───────────────────────────────────────────
document.getElementById("DeleteMsgBtn").addEventListener("click", async () => {
    if (!state.openMessage) return;
    await deleteMessages([state.openMessage.uid]);
    showDetailEmpty();
    state.openMessage = null;
});

document.getElementById("FlagMsgBtn").addEventListener("click", async () => {
    if (!state.openMessage) return;
    const flagged = !state.openMessage.flagged;
    state.openMessage.flagged = flagged;
    await api.patch(`/api/message/${state.openMessage.uid}/flags?folder=${encodeURIComponent(state.currentFolder)}`, { flagged });
    toast(flagged ? "Message flagged." : "Flag removed.", "success");
    const el = document.querySelector(`.msg-item[data-uid="${state.openMessage.uid}"]`);
    if (el) el.classList.toggle("flagged", flagged);
});

document.getElementById("MarkUnreadMsgBtn").addEventListener("click", async () => {
    if (!state.openMessage) return;
    await api.patch(`/api/message/${state.openMessage.uid}/flags?folder=${encodeURIComponent(state.currentFolder)}`, { seen: false });
    toast("Marked as unread.", "success");
    const el = document.querySelector(`.msg-item[data-uid="${state.openMessage.uid}"]`);
    if (el) el.classList.add("unread");
});

document.getElementById("PrintMsgBtn").addEventListener("click", () => {
    const frame = document.getElementById("DetailBodyFrame");
    if (frame.contentWindow) frame.contentWindow.print();
});

// ─── Bulk toolbar ─────────────────────────────────────────────────────────────
document.getElementById("SelectAll").addEventListener("change", (e) => {
    state.selectedUids.clear();
    document.querySelectorAll(".msg-check").forEach(cb => {
        cb.checked = e.target.checked;
        const uid = parseInt(cb.dataset.uid);
        if (e.target.checked) state.selectedUids.add(uid);
        cb.closest(".msg-item").classList.toggle("selected", e.target.checked);
    });
});

document.getElementById("DeleteSelectedBtn").addEventListener("click", async () => {
    if (!state.selectedUids.size) return;
    await deleteMessages([...state.selectedUids]);
});

document.getElementById("MarkReadBtn").addEventListener("click", async () => {
    if (!state.selectedUids.size) return;
    await Promise.all([...state.selectedUids].map(uid =>
        api.patch(`/api/message/${uid}/flags?folder=${encodeURIComponent(state.currentFolder)}`, { seen: true })
    ));
    [...state.selectedUids].forEach(uid => document.querySelector(`.msg-item[data-uid="${uid}"]`)?.classList.remove("unread"));
    toast("Marked as read.", "success");
});

document.getElementById("MarkUnreadBtn").addEventListener("click", async () => {
    if (!state.selectedUids.size) return;
    await Promise.all([...state.selectedUids].map(uid =>
        api.patch(`/api/message/${uid}/flags?folder=${encodeURIComponent(state.currentFolder)}`, { seen: false })
    ));
    [...state.selectedUids].forEach(uid => document.querySelector(`.msg-item[data-uid="${uid}"]`)?.classList.add("unread"));
    toast("Marked as unread.", "success");
});

// Move dropdown
document.getElementById("MoveBtn").addEventListener("click", (e) => {
    const dd = document.getElementById("MoveDropdown");
    if (dd.style.display === "none") {
        dd.innerHTML = state.folders.map(f =>
            `<div class="move-opt" data-path="${esc(f.path)}">${esc(f.name)}</div>`
        ).join("");
        dd.querySelectorAll(".move-opt").forEach(opt => {
            opt.addEventListener("click", async () => {
                dd.style.display = "none";
                await moveSelected(opt.dataset.path);
            });
        });
        dd.style.display = "";
        e.stopPropagation();
    } else dd.style.display = "none";
});
document.addEventListener("click", () => {
    const dd = document.getElementById("MoveDropdown");
    if (dd) dd.style.display = "none";
    hideContextMenu();
});

async function moveSelected(dest) {
    if (!state.selectedUids.size) return;
    await Promise.all([...state.selectedUids].map(uid =>
        api.post("/api/message/move", { uid, folder: state.currentFolder, destination: dest })
    ));
    toast("Moved to " + dest, "success");
    loadMessages(state.currentFolder, state.page);
}

async function deleteMessages(uids) {
    await Promise.all(uids.map(uid =>
        api.delete(`/api/message/${uid}?folder=${encodeURIComponent(state.currentFolder)}`)
    ));
    toast(`${uids.length} message(s) deleted.`, "success");
    loadMessages(state.currentFolder, state.page);
}

// ─── New folder ───────────────────────────────────────────────────────────────
document.getElementById("NewFolderBtn").addEventListener("click", async () => {
    const name = prompt("Enter new folder name:");
    if (!name) return;
    const data = await api.post("/api/folder", { name });
    if (data.error) toast(data.error, "error");
    else { toast("Folder created.", "success"); loadFolders(); }
});

// ─── Context menus ────────────────────────────────────────────────────────────
function showMsgContextMenu(e, msg) {
    e.preventDefault();
    const menu = document.getElementById("ContextMenu");
    menu.innerHTML = `
        <div class="ctx-item" data-action="open"><i class="fa fa-envelope-open"></i> Open</div>
        <div class="ctx-item" data-action="reply"><i class="fa fa-reply"></i> Reply</div>
        <div class="ctx-item" data-action="forward"><i class="fa fa-share"></i> Forward</div>
        <div class="ctx-sep"></div>
        <div class="ctx-item" data-action="markread"><i class="fa fa-envelope-open"></i> Mark as Read</div>
        <div class="ctx-item" data-action="markunread"><i class="fa fa-envelope"></i> Mark as Unread</div>
        <div class="ctx-item" data-action="flag"><i class="fa fa-flag"></i> ${msg.flagged ? "Remove Flag" : "Flag"}</div>
        <div class="ctx-sep"></div>
        <div class="ctx-item" data-action="delete"><i class="fa fa-trash"></i> Delete</div>
    `;
    positionMenu(menu, e);
    menu.querySelectorAll(".ctx-item").forEach(item => {
        item.addEventListener("click", () => {
            hideContextMenu();
            if      (item.dataset.action === "open")       openMessage(msg.uid);
            else if (item.dataset.action === "reply")      { openMessage(msg.uid).then(() => startCompose("reply")); }
            else if (item.dataset.action === "forward")    { openMessage(msg.uid).then(() => startCompose("forward")); }
            else if (item.dataset.action === "markread")   api.patch(`/api/message/${msg.uid}/flags?folder=${encodeURIComponent(state.currentFolder)}`, { seen: true });
            else if (item.dataset.action === "markunread") api.patch(`/api/message/${msg.uid}/flags?folder=${encodeURIComponent(state.currentFolder)}`, { seen: false });
            else if (item.dataset.action === "flag")       api.patch(`/api/message/${msg.uid}/flags?folder=${encodeURIComponent(state.currentFolder)}`, { flagged: !msg.flagged });
            else if (item.dataset.action === "delete")     deleteMessages([msg.uid]);
        });
    });
}

function showFolderContextMenu(e, folder) {
    e.preventDefault();
    const menu = document.getElementById("ContextMenu");
    menu.innerHTML = `
        <div class="ctx-item" data-action="open"><i class="fa fa-folder-open"></i> Open</div>
        <div class="ctx-item" data-action="delete"><i class="fa fa-folder-minus"></i> Delete Folder</div>
    `;
    positionMenu(menu, e);
    menu.querySelector('[data-action="open"]').addEventListener("click", () => { hideContextMenu(); loadMessages(folder.path, 1); });
    menu.querySelector('[data-action="delete"]').addEventListener("click", async () => {
        hideContextMenu();
        if (!confirm(`Delete folder "${folder.name}"?`)) return;
        const data = await api.delete("/api/folder", { path: folder.path });
        if (data.error) toast(data.error, "error");
        else { toast("Folder deleted.", "success"); loadFolders(); }
    });
}

function positionMenu(menu, e) {
    menu.style.display = "";
    menu.style.top = e.clientY + "px";
    menu.style.left = e.clientX + "px";
    // keep in viewport
    const r = menu.getBoundingClientRect();
    if (r.right > window.innerWidth)  menu.style.left = (e.clientX - r.width)  + "px";
    if (r.bottom > window.innerHeight) menu.style.top = (e.clientY - r.height) + "px";
    e.stopPropagation();
}
function hideContextMenu() { document.getElementById("ContextMenu").style.display = "none"; }

// ─── Panel display helpers ────────────────────────────────────────────────────
function showReadPane() {
    document.getElementById("MsgDetailEmpty").style.display = "none";
    document.getElementById("ComposePane").style.display = "none";
    document.getElementById("MsgReadPane").style.display = "flex";
    document.getElementById("MsgReadPane").style.flexDirection = "column";
    document.getElementById("MsgReadPane").style.flex = "1";
    document.getElementById("MsgReadPane").style.overflow = "hidden";
}
function showComposePane() {
    document.getElementById("MsgDetailEmpty").style.display = "none";
    document.getElementById("MsgReadPane").style.display = "none";
    document.getElementById("ComposePane").style.display = "flex";
    document.getElementById("ComposePane").style.flexDirection = "column";
    document.getElementById("ComposePane").style.flex = "1";
    document.getElementById("ComposePane").style.overflow = "hidden";
}
function showDetailEmpty() {
    document.getElementById("MsgDetailEmpty").style.display = "";
    document.getElementById("MsgReadPane").style.display = "none";
    document.getElementById("ComposePane").style.display = "none";
}
function closeComposePane() {
    state.composeMode = null;
    if (state.openMessage) showReadPane();
    else showDetailEmpty();
}

// ─── Attachment download ──────────────────────────────────────────────────────
function downloadAttachment(att) {
    const bytes = Uint8Array.from(atob(att.data), c => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: att.contentType || "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = att.filename; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ─── Utilities ────────────────────────────────────────────────────────────────
function esc(s) {
    return String(s || "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

function formatAddresses(addrs) {
    if (!addrs || !addrs.length) return "";
    return addrs.map(a => {
        const display = a.name ? `${esc(a.name)} &lt;${esc(a.address)}&gt;` : esc(a.address || "");
        return `<a href="mailto:${esc(a.address)}" style="color:inherit">${display}</a>`;
    }).join(", ");
}

function formatAddressesPlain(addrs) {
    if (!addrs || !addrs.length) return "";
    return addrs.map(a => a.name ? `${a.name} <${a.address}>` : (a.address || "")).join(", ");
}

function formatDate(date) {
    const now = new Date();
    const isToday = date.toDateString() === now.toDateString();
    if (isToday) return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const diff = (now - date) / 86400000;
    if (diff < 7) return date.toLocaleDateString([], { weekday: "short" });
    return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function formatSize(bytes) {
    if (!bytes) return "";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / 1048576).toFixed(1) + " MB";
}

// ─── Boot ─────────────────────────────────────────────────────────────────────
checkSession();
