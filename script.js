
"use strict";

/* =========================================
   PULSECHAT — MAIN APPLICATION
   Supabase Auth + Realtime
   PeerJS + Messaging + Media + Calls
========================================= */

// 1. CONFIGURATION
const SUPABASE_URL = "https://rtcgsqsitvuvtuybrmpr.supabase.co";
const SUPABASE_KEY = "sb_publishable__9VPhBJDuGhOEfK4yeJpfg_2lJxtXSM";

const MAX_FILE_SIZE = 1024 * 1024;
const STORAGE_CONTACTS = "pulsechat_contacts_v1";
const STORAGE_STATUS = "pulsechat_status_v1";

let db = null;
let currentUser = null;
let currentContact = null;
let peer = null;
let activeCall = null;
let incomingCall = null;
let localStream = null;
let mediaRecorder = null;
let voiceChunks = [];
let isRegisterMode = false;
let currentLanguage = "en";
let currentTheme = localStorage.getItem("pulse_theme") || "light";
let contacts = [];
let realtimeChannel = null;
let toastTimer = null;
let callTimeout = null;
let activatedUserId = null;

const $ = id => document.getElementById(id);

// 2. INITIALIZATION
document.addEventListener("DOMContentLoaded", async () => {
  try {
    if (!window.supabase?.createClient) {
      throw new Error("Supabase library not loaded.");
    }

    db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

    loadLocalContacts();
    applyTheme();
    setLanguage("en");
    setupAuthForm();
    setupGoogleLogin();
    setupEnterToSend();

    const { data, error } = await db.auth.getSession();
    if (error) throw error;

    if (data.session?.user) {
      await activateUser(data.session.user);
    } else {
      showScreen("authScreen");
    }

    db.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_IN" && session?.user) {
        setTimeout(() => activateUser(session.user), 0);
      }

      if (event === "SIGNED_OUT") {
        activatedUserId = null;
        currentUser = null;
        currentContact = null;
        endActiveCall();
        stopRealtime();
        destroyPeer();
        showScreen("authScreen");
      }
    });

  } catch (error) {
    console.error("Initialization:", error);
    showToast(error.message || "Application initialization failed.");
  }
});

// 3. SCREEN MANAGEMENT
function showScreen(screenId) {
  ["authScreen", "mainApp", "adminPanel"].forEach(id => {
    const element = $(id);
    if (element) element.classList.toggle("hidden", id !== screenId);
  });
}

// 4. AUTHENTICATION
function setupAuthForm() {
  $("authForm")?.addEventListener("submit", event => {
    event.preventDefault();
    isRegisterMode ? registerUser() : loginUser();
  });

  $("authModeBtn")?.addEventListener("click", toggleAuthMode);
}

function setAuthMessage(message, error = false) {
  const element = $("authMessage");
  if (!element) return;
  element.textContent = message;
  element.style.color = error ? "#dc2626" : "#00a884";
}

function setAuthLoading(loading) {
  const button = $("authSubmit");
  if (!button) return;

  button.disabled = loading;
  button.textContent = loading
    ? "Please wait..."
    : isRegisterMode ? "Create Account" : "Sign In";
}

function toggleAuthMode() {
  isRegisterMode = !isRegisterMode;

  $("nameGroup")?.classList.toggle("hidden", !isRegisterMode);
  $("handleGroup")?.classList.toggle("hidden", !isRegisterMode);

  if ($("authDescription")) {
    $("authDescription").textContent = isRegisterMode
      ? "Create your PulseChat account"
      : "Sign in to your PulseChat account";
  }

  if ($("authModeBtn")) {
    $("authModeBtn").textContent = isRegisterMode
      ? "Already have an account? Sign In"
      : "Create a new account";
  }

  setAuthLoading(false);
  setAuthMessage("");
}

async function registerUser() {
  if (!db) return;

  const name = $("loginName")?.value.trim();
  const username = $("loginHandle")?.value.trim().replace(/^@/, "");
  const email = $("loginEmail")?.value.trim();
  const password = $("loginPassword")?.value;

  if (!name || !username || !email || !password) {
    setAuthMessage("Please complete all fields.", true);
    return;
  }

  if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) {
    setAuthMessage("Username must contain 3-24 letters, numbers or underscores.", true);
    return;
  }

  if (password.length < 6) {
    setAuthMessage("Password must be at least 6 characters.", true);
    return;
  }

  setAuthLoading(true);
  setAuthMessage("");

  try {
    const { data, error } = await db.auth.signUp({
      email,
      password,
      options: {
        data: { display_name: name, username }
      }
    });

    if (error) throw error;

    if (data.session && data.user) {
      await activateUser(data.user);
    } else {
      setAuthMessage("Account created. Confirm your email, then sign in.");
    }
  } catch (error) {
    setAuthMessage(error.message, true);
  } finally {
    setAuthLoading(false);
  }
}

async function loginUser() {
  if (!db) return;

  const email = $("loginEmail")?.value.trim();
  const password = $("loginPassword")?.value;

  if (!email || !password) {
    setAuthMessage("Enter your email and password.", true);
    return;
  }

  setAuthLoading(true);
  setAuthMessage("");

  try {
    const { data, error } = await db.auth.signInWithPassword({
      email, password
    });

    if (error) throw error;
    await activateUser(data.user);
  } catch (error) {
    setAuthMessage(error.message, true);
  } finally {
    setAuthLoading(false);
  }
}

function setupGoogleLogin() {
  $("googleLoginBtn")?.addEventListener("click", signInWithGoogle);
}

async function signInWithGoogle() {
  if (!db) return;

  try {
    const { error } = await db.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: window.location.origin + window.location.pathname
      }
    });

    if (error) throw error;
  } catch (error) {
    showToast(error.message);
  }
}

// 5. USER ACTIVATION
async function activateUser(user) {
  if (!user || !db) return;
  if (activatedUserId === user.id) return;

  activatedUserId = user.id;
  currentUser = user;

  const metadata = user.user_metadata || {};
  const name = metadata.display_name ||
    metadata.full_name ||
    user.email?.split("@")[0] ||
    "PulseChat User";

  if ($("myDisplayName")) $("myDisplayName").textContent = name;
  if ($("myAvatar")) $("myAvatar").textContent = name.charAt(0).toUpperCase();
  if ($("profileDisplayName")) $("profileDisplayName").value = name;
  if ($("profileUsername")) $("profileUsername").value = metadata.username || "";
  if ($("profileUserId")) $("profileUserId").textContent = "User ID: " + user.id;
  if ($("networkBadge")) $("networkBadge").textContent = "Connecting...";

  showScreen("mainApp");
  renderContacts();
  renderStatuses();
  startPeer();
  subscribeMessages();
}

async function logoutUser() {
  if (!db) return;

  try {
    endActiveCall();
    stopRealtime();
    destroyPeer();

    const { error } = await db.auth.signOut();
    if (error) throw error;

    currentUser = null;
    currentContact = null;
    activatedUserId = null;
    showScreen("authScreen");
  } catch (error) {
    showToast(error.message);
  }
}

function destroyPeer() {
  if (peer) {
    try { peer.destroy(); } catch (error) {
      console.warn(error);
    }
    peer = null;
  }
}

// 6. PROFILE
function openProfilePanel() {
  if (!currentUser) return;

  const metadata = currentUser.user_metadata || {};

  if ($("profileDisplayName")) {
    $("profileDisplayName").value = metadata.display_name || metadata.full_name || "";
  }

  if ($("profileUsername")) {
    $("profileUsername").value = metadata.username || "";
  }

  if ($("profileBio")) $("profileBio").value = metadata.bio || "";
  openModal("profilePanel");
}

async function saveProfile() {
  if (!currentUser || !db) return;

  const name = $("profileDisplayName")?.value.trim();
  const bio = $("profileBio")?.value.trim();

  if (!name) {
    showToast("Name is required.");
    return;
  }

  try {
    const { data, error } = await db.auth.updateUser({
      data: {
        ...currentUser.user_metadata,
        display_name: name,
        bio
      }
    });

    if (error) throw error;
    currentUser = data.user;

    if ($("myDisplayName")) $("myDisplayName").textContent = name;
    if ($("myAvatar")) $("myAvatar").textContent = name.charAt(0).toUpperCase();

    closeModal("profilePanel");
    showToast("Profile updated.");
  } catch (error) {
    showToast(error.message);
  }
}

// 7. CONTACTS
function loadLocalContacts() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_CONTACTS) || "[]");
    contacts = Array.isArray(saved) ? saved : [];
  } catch {
    contacts = [];
  }
}

function saveLocalContacts() {
  localStorage.setItem(STORAGE_CONTACTS, JSON.stringify(contacts));
}

function addContact(contact) {
  if (!contact?.peerId) return;

  const existing = contacts.find(item => item.peerId === contact.peerId);

  if (existing) Object.assign(existing, contact);
  else contacts.push(contact);

  saveLocalContacts();
  renderContacts();
}

function renderContacts() {
  const container = $("contactsContainer");
  if (!container) return;

  container.innerHTML = "";

  contacts.forEach(contact => {
    const item = document.createElement("div");
    item.className = "contact-item";

    if (currentContact?.peerId === contact.peerId) {
      item.classList.add("active");
    }

    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.textContent = (contact.name || "U").charAt(0).toUpperCase();

    const info = document.createElement("div");
    info.className = "contact-info";

    const title = document.createElement("h4");
    title.textContent = contact.name || "Unknown User";

    const preview = document.createElement("p");
    preview.textContent = contact.lastMessage || contact.peerId;

    info.append(title, preview);
    item.append(avatar, info);
    item.addEventListener("click", () => openChat(contact));
    container.appendChild(item);
  });
}

function filterContacts() {
  const search = $("contactSearch")?.value.toLowerCase() || "";

  document.querySelectorAll(".contact-item").forEach(item => {
    item.style.display = item.textContent.toLowerCase().includes(search)
      ? "flex" : "none";
  });
}

// 8. PEERJS CONNECTION
function startPeer() {
  if (!currentUser || typeof Peer === "undefined") {
    if ($("networkBadge")) $("networkBadge").textContent = "PeerJS unavailable";
    return;
  }

  destroyPeer();
  peer = new Peer(undefined, { debug: 1 });

  peer.on("open", id => {
    if ($("peerIdDisplay")) $("peerIdDisplay").textContent = id;
    if ($("networkBadge")) $("networkBadge").textContent = "Online";
  });

  peer.on("connection", setupPeerConnection);
  peer.on("call", showIncomingCall);

  peer.on("error", error => {
    console.error("Peer error:", error);
    showToast("Connection error: " + error.type);
  });

  peer.on("disconnected", () => {
    if ($("networkBadge")) $("networkBadge").textContent = "Reconnecting...";
    if (peer && !peer.destroyed) peer.reconnect();
  });

  peer.on("close", () => {
    if ($("networkBadge")) $("networkBadge").textContent = "Offline";
  });
}

function copyPeerId() {
  const id = $("peerIdDisplay")?.textContent;

  if (!id || id === "...") {
    showToast("Live ID not ready.");
    return;
  }

  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(id)
      .then(() => showToast("Live ID copied."))
      .catch(() => showToast("Could not copy ID."));
  } else {
    showToast("Clipboard is unavailable.");
  }
}

function connectPeer() {
  const friendId = $("friendPeerInput")?.value.trim();

  if (!friendId) return showToast("Enter a Live ID.");
  if (!peer || !peer.open) return showToast("Your connection is not ready.");
  if (friendId === peer.id) return showToast("You cannot connect to yourself.");

  const existing = contacts.find(item => item.peerId === friendId);

  const connection = peer.connect(friendId, { reliable: true });
  setupPeerConnection(connection);

  addContact({
    peerId: friendId,
    name: existing?.name || "PulseChat Friend",
    lastMessage: "Connecting..."
  });

  if ($("friendPeerInput")) $("friendPeerInput").value = "";
  if (existing) openChat(existing);

  showToast("Connecting to friend...");
}

function setupPeerConnection(connection) {
  if (!connection) return;

  connection.on("open", () => {
    let contact = contacts.find(item => item.peerId === connection.peer);

    if (!contact) {
      contact = {
        peerId: connection.peer,
        name: "PulseChat Friend",
        lastMessage: "Connected"
      };
      addContact(contact);
    }

    showToast("Friend connected.");
  });

  connection.on("data", data => receivePeerMessage(connection.peer, data));
  connection.on("close", () => showToast("Friend disconnected."));
  connection.on("error", error => {
    console.error(error);
    showToast("Peer connection failed.");
  });
}

function getConnection() {
  if (!peer || !currentContact) return null;

  const list = peer.connections[currentContact.peerId] || [];
  return list.find(connection => connection.open) || null;
}

// 9. CHAT
function openChat(contact) {
  if (!contact) return;

  currentContact = contact;

  $("chatEmpty")?.classList.add("hidden");
  $("chatTopbar")?.classList.remove("hidden");
  $("messagesFeed")?.classList.remove("hidden");
  $("composer")?.classList.remove("hidden");

  if ($("activePeerName")) $("activePeerName").textContent = contact.name || "Friend";
  if ($("activePeerAvatar")) {
    $("activePeerAvatar").textContent = (contact.name || "U").charAt(0).toUpperCase();
  }
  if ($("activePeerStatus")) $("activePeerStatus").textContent = "Peer connection";

  $("appShell")?.classList.add("chat-open");
  $("mainApp")?.classList.add("chat-open");

  if ($("messagesFeed")) $("messagesFeed").innerHTML = "";

  renderContacts();
  renderLocalMessages(contact);
  loadCloudMessages(contact);
}

function showSidebar() {
  $("mainApp")?.classList.remove("chat-open");
  $("appShell")?.classList.remove("chat-open");
}

// 10. LOCAL MESSAGE STORAGE
function localMessageKey(contact) {
  return "pulse_history_" + contact.peerId;
}

function getLocalMessages(contact) {
  try {
    const saved = JSON.parse(localStorage.getItem(localMessageKey(contact)) || "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

function saveLocalMessage(contact, message) {
  const list = getLocalMessages(contact);
  list.push(message);

  localStorage.setItem(
    localMessageKey(contact),
    JSON.stringify(list.slice(-200))
  );
}

function renderLocalMessages(contact) {
  getLocalMessages(contact).forEach(displayMessage);
}

// 11. MESSAGE DISPLAY
function displayMessage(message) {
  const feed = $("messagesFeed");
  if (!feed || !message) return;

  const bubble = document.createElement("div");
  bubble.className = "message " +
    (message.sender === "me" ? "sent" : "received");

  const content = document.createElement("div");

  if (message.type === "image" && message.content) {
    const image = document.createElement("img");
    image.src = message.content;
    image.alt = "Shared image";
    image.style.maxWidth = "220px";
    image.style.maxHeight = "220px";
    image.style.borderRadius = "10px";
    content.appendChild(image);

  } else if (message.type === "voice" && message.content) {
    const audio = document.createElement("audio");
    audio.controls = true;
    audio.src = message.content;
    audio.style.maxWidth = "220px";
    content.appendChild(audio);

  } else if (message.type === "document" && message.content) {
    const link = document.createElement("a");
    link.href = message.content;
    link.download = message.fileName || "document";
    link.textContent = "Download " + (message.fileName || "document");
    link.style.color = "inherit";
    link.style.textDecoration = "underline";
    content.appendChild(link);

  } else {
    content.textContent = message.content || "";
  }

  const time = document.createElement("span");
  time.className = "message-time";
  time.textContent = new Date(message.created_at || Date.now())
    .toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  bubble.append(content, time);
  feed.appendChild(bubble);
  feed.scrollTop = feed.scrollHeight;
}

// 12. SEND AND RECEIVE TEXT
async function sendTextMessage() {
  if (!currentUser || !currentContact) {
    showToast("Select a conversation first.");
    return;
  }

  const input = $("textInput");
  const content = input?.value.trim();
  if (!content) return;

  input.value = "";

  const message = {
    sender: "me",
    type: "text",
    content,
    created_at: new Date().toISOString()
  };

  saveLocalMessage(currentContact, message);
  displayMessage(message);

  currentContact.lastMessage = content;
  saveLocalContacts();
  renderContacts();

  const connection = getConnection();

  if (connection) {
    try {
      connection.send({
        type: "text",
        content,
        created_at: message.created_at
      });
    } catch (error) {
      console.error(error);
      showToast("Peer message could not be sent.");
    }
  }

  if (currentContact.userId && db) {
    try {
      const { error } = await db.from("messages").insert({
        sender_id: currentUser.id,
        receiver_id: currentContact.userId,
        content
      });

      if (error) throw error;
    } catch (error) {
      console.error("Cloud message error:", error);
      showToast("Cloud message failed.");
    }
  } else if (!connection) {
    showToast("Saved locally. Friend is not connected.");
  }
}

function receivePeerMessage(peerId, data) {
  if (!data || typeof data !== "object") return;

  const contact = contacts.find(item => item.peerId === peerId);
  if (!contact) return;

  if (!["text", "image", "document", "voice"].includes(data.type)) return;
  if (typeof data.content !== "string") return;
  if (data.content.length > 2 * 1024 * 1024) return;

  const message = {
    sender: "other",
    type: data.type,
    content: data.content,
    fileName: typeof data.fileName === "string" ? data.fileName : "",
    created_at: data.created_at || new Date().toISOString()
  };

  saveLocalMessage(contact, message);

  contact.lastMessage = data.type === "text" ? data.content : "Media message";
  saveLocalContacts();
  renderContacts();

  if (currentContact?.peerId === peerId) displayMessage(message);
  else showToast("New message from " + contact.name);
}

// 13. CLOUD MESSAGE HISTORY
async function loadCloudMessages(contact) {
  if (!currentUser || !contact?.userId || !db) return;

  try {
    const { data, error } = await db
      .from("messages")
      .select("*")
      .or(
        `and(sender_id.eq.${currentUser.id},receiver_id.eq.${contact.userId}),and(sender_id.eq.${contact.userId},receiver_id.eq.${currentUser.id})`
      )
      .order("created_at", { ascending: true })
      .limit(100);

    if (error) throw error;
    if (currentContact?.peerId !== contact.peerId) return;

    const local = getLocalMessages(contact);

    data.forEach(row => {
      const duplicate = local.some(message =>
        message.cloudId && message.cloudId === row.id
      );

      if (duplicate) return;

      const message = {
        sender: row.sender_id === currentUser.id ? "me" : "other",
        type: "text",
        content: row.content,
        created_at: row.created_at,
        cloudId: row.id
      };

      saveLocalMessage(contact, message);
      displayMessage(message);
    });
  } catch (error) {
    console.error("Message history:", error);
    showToast("Could not load cloud messages.");
  }
}

// 14. REALTIME
function subscribeMessages() {
  if (!currentUser || !db) return;

  stopRealtime();

  realtimeChannel = db
    .channel("pulse-messages-" + currentUser.id)
    .on("postgres_changes", {
      event: "INSERT",
      schema: "public",
      table: "messages",
      filter: "receiver_id=eq." + currentUser.id
    }, payload => {
      const row = payload.new;
      if (!row || row.sender_id === currentUser.id) return;

      let contact = contacts.find(item => item.userId === row.sender_id);

      if (!contact) {
        showToast("New message received. Add this user to contacts to chat.");
        return;
      }

      const duplicate = getLocalMessages(contact).some(item =>
        item.cloudId && item.cloudId === row.id
      );

      if (!duplicate) {
        const message = {
          sender: "other",
          type: "text",
          content: row.content,
          created_at: row.created_at,
          cloudId: row.id
        };

        saveLocalMessage(contact, message);

        if (currentContact?.peerId === contact.peerId) {
          displayMessage(message);
        }
      }

      contact.lastMessage = row.content;
      saveLocalContacts();
      renderContacts();

      if (currentContact?.peerId !== contact.peerId) {
        showToast("New cloud message received.");
      }
    })
    .subscribe(status => {
      if (status === "SUBSCRIBED" && $("networkBadge")) {
        $("networkBadge").textContent = "Online";
      }
    });
}

function stopRealtime() {
  if (realtimeChannel && db) {
    db.removeChannel(realtimeChannel);
    realtimeChannel = null;
  }
}

// 15. FILES
function validateFile(file) {
  if (!file) return false;

  if (file.size > MAX_FILE_SIZE) {
    showToast("File must be smaller than 1 MB.");
    return false;
  }

  return true;
}

function sendMediaFile(file, type) {
  if (!currentContact) {
    showToast("Select a conversation.");
    return;
  }

  if (!validateFile(file)) return;

  const connection = getConnection();
  if (!connection) {
    showToast("Friend must be connected.");
    return;
  }

  const reader = new FileReader();

  reader.onload = () => {
    const message = {
      sender: "me",
      type,
      content: reader.result,
      fileName: file.name || "",
      created_at: new Date().toISOString()
    };

    try {
      connection.send({
        type,
        content: message.content,
        fileName: message.fileName,
        created_at: message.created_at
      });

      saveLocalMessage(currentContact, message);
      displayMessage(message);

      currentContact.lastMessage =
        type === "image" ? "Photo" : "Document";

      saveLocalContacts();
      renderContacts();
      showToast("File sent.");
    } catch (error) {
      console.error(error);
      showToast("Could not send file.");
    }
  };

  reader.onerror = () => showToast("Could not read file.");
  reader.readAsDataURL(file);
}

function handleImageUpload(event) {
  const file = event.target.files?.[0];
  if (file && !file.type.startsWith("image/")) {
    showToast("Please select an image.");
  } else if (file) {
    sendMediaFile(file, "image");
  }

  event.target.value = "";
}

function handleDocUpload(event) {
  const file = event.target.files?.[0];
  if (file) sendMediaFile(file, "document");
  event.target.value = "";
}

// 16. VOICE RECORDING
async function toggleVoiceNote() {
  if (!currentContact) return showToast("Select a conversation.");

  if (!navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined") {
    return showToast("Voice recording is not supported.");
  }

  if (mediaRecorder?.state === "recording") {
    mediaRecorder.stop();
    return;
  }

  try {
    if (!getConnection()) return showToast("Friend must be connected.");

    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    voiceChunks = [];

    mediaRecorder = new MediaRecorder(stream);

    mediaRecorder.ondataavailable = event => {
      if (event.data.size) voiceChunks.push(event.data);
    };

    mediaRecorder.onstop = () => {
      const blob = new Blob(voiceChunks, {
        type: mediaRecorder.mimeType || "audio/webm"
      });

      stream.getTracks().forEach(track => track.stop());

      if (blob.size > MAX_FILE_SIZE) {
        showToast("Voice message is too large.");
        return;
      }

      const reader = new FileReader();

      reader.onload = () => {
        const connection = getConnection();
        if (!connection) return showToast("Friend disconnected.");

        const message = {
          sender: "me",
          type: "voice",
          content: reader.result,
          created_at: new Date().toISOString()
        };

        connection.send({
          type: "voice",
          content: reader.result,
          created_at: message.created_at
        });

        saveLocalMessage(currentContact, message);
        displayMessage(message);
        currentContact.lastMessage = "Voice message";
        saveLocalContacts();
        renderContacts();
        showToast("Voice message sent.");
      };

      reader.readAsDataURL(blob);
    };

    mediaRecorder.start();
    showToast("Recording started. Press microphone to stop.");
  } catch (error) {
    console.error(error);
    showToast("Microphone permission denied or unavailable.");
  }
}

// 17. STATUS
function getStatuses() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_STATUS) || "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

function renderStatuses() {
  const container = $("snapsContainer");
  if (!container) return;

  container.innerHTML = "";
  const now = Date.now();

  const statuses = getStatuses().filter(status =>
    now - status.createdAt < 86400000
  );

  localStorage.setItem(STORAGE_STATUS, JSON.stringify(statuses));

  statuses.forEach(status => {
    const item = document.createElement("div");
    item.className = "snap-item";

    const avatar = document.createElement("div");
    avatar.className = "snap-avatar";
    avatar.textContent = (status.name || "U").charAt(0).toUpperCase();

    const name = document.createElement("span");
    name.textContent = status.name || "User";

    item.append(avatar, name);
    item.onclick = () => showToast(status.text || "Status");
    container.appendChild(item);
  });
}

function createSnap() {
  if (!currentUser) return;

  const text = $("snapText")?.value.trim();
  if (!text) return showToast("Write something for your status.");

  const statuses = getStatuses();

  statuses.unshift({
    id: crypto.randomUUID(),
    name: currentUser.user_metadata?.display_name ||
      currentUser.email?.split("@")[0] || "User",
    text,
    createdAt: Date.now()
  });

  localStorage.setItem(STORAGE_STATUS, JSON.stringify(statuses));

  if ($("snapText")) $("snapText").value = "";
  renderStatuses();
  closeModal("createSnapModal");
  showToast("Status saved on this device.");
}

// 18. EMOJI
function toggleEmojiPicker() {
  $("emojiPicker")?.classList.toggle("hidden");
}

function insertEmoji(emoji) {
  const input = $("textInput");
  if (!input) return;

  input.value += emoji;
  input.focus();
}

// 19. THEME AND LANGUAGE
function toggleTheme() {
  currentTheme = currentTheme === "dark" ? "light" : "dark";
  localStorage.setItem("pulse_theme", currentTheme);
  applyTheme();
}

function applyTheme() {
  document.body.classList.toggle("dark", currentTheme === "dark");
}

function setLanguage(language) {
  currentLanguage = "en";

  const root = $("htmlRoot") || document.documentElement;
  root.lang = "en";
  root.dir = "ltr";

  if ($("contactSearch")) {
    $("contactSearch").placeholder = "Search people...";
  }

  document.querySelectorAll(".languages button").forEach(button => {
    button.classList.toggle("active", button.textContent.trim() === "English");
  });
}

// 20. MODALS AND CONTACT INFO
function openModal(id) {
  $(id)?.classList.add("active");
}

function closeModal(id) {
  $(id)?.classList.remove("active");
}

function openContactInfo() {
  if (!currentContact) return;

  if ($("contactInfoName")) {
    $("contactInfoName").textContent = currentContact.name || "Friend";
  }

  if ($("contactInfoId")) {
    $("contactInfoId").textContent = currentContact.peerId || "";
  }

  if ($("contactInfoStatus")) {
    $("contactInfoStatus").textContent = "PulseChat contact";
  }

  if ($("contactInfoAvatar")) {
    $("contactInfoAvatar").textContent =
      (currentContact.name || "U").charAt(0).toUpperCase();
  }

  openModal("contactInfoModal");
}

function toggleChatMenu() {
  showToast("More chat features are being prepared.");
}

// 21. CALL MANAGEMENT
function clearCallTimeout() {
  if (callTimeout) {
    clearTimeout(callTimeout);
    callTimeout = null;
  }
}

function showIncomingCall(call) {
  if (!call) return;

  if (activeCall || incomingCall) {
    call.close();
    return;
  }

  incomingCall = call;

  const callerName = currentContact?.peerId === call.peer
    ? currentContact.name
    : "PulseChat user";

  const isVideo = call.metadata?.video === true;

  let overlay = $("incomingCallOverlay");

  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "incomingCallOverlay";
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:99999;display:flex;" +
      "align-items:center;justify-content:center;background:rgba(0,0,0,.75);padding:20px;";
    document.body.appendChild(overlay);
  }

  const panel = document.createElement("div");
  panel.style.cssText =
    "width:100%;max-width:360px;background:white;color:#111827;" +
    "border-radius:20px;padding:28px 22px;text-align:center;" +
    "font-family:Arial,sans-serif;box-shadow:0 20px 60px rgba(0,0,0,.3);";

  const icon = document.createElement("div");
  icon.textContent = isVideo ? "📹" : "☎";
  icon.style.cssText =
    "font-size:36px;margin:0 auto 14px;width:68px;height:68px;" +
    "border-radius:50%;background:#e8f5ee;display:flex;align-items:center;justify-content:center;";

  const heading = document.createElement("h2");
  heading.textContent = "Incoming " + (isVideo ? "Video" : "Voice") + " Call";

  const name = document.createElement("p");
  name.textContent = callerName || "PulseChat user";
  name.style.color = "#64748b";

  const actions = document.createElement("div");
  actions.style.cssText = "display:flex;gap:12px;justify-content:center;margin-top:22px;";

  const accept = document.createElement("button");
  accept.textContent = "Accept";
  accept.style.cssText =
    "border:0;border-radius:10px;padding:13px 22px;background:#00a884;color:white;font-weight:bold;cursor:pointer;";

  const reject = document.createElement("button");
  reject.textContent = "Reject";
  reject.style.cssText =
    "border:0;border-radius:10px;padding:13px 22px;background:#ef4444;color:white;font-weight:bold;cursor:pointer;";

  actions.append(accept, reject);
  panel.append(icon, heading, name, actions);
  overlay.replaceChildren(panel);

  accept.addEventListener("click", () => {
    if (incomingCall !== call) return;
    removeIncomingCallUI();
    receiveCall(call);
  });

  reject.addEventListener("click", () => {
    if (incomingCall !== call) return;
    incomingCall = null;
    call.close();
    removeIncomingCallUI();
    showToast("Call rejected.");
  });

  call.on("close", () => {
    if (incomingCall === call) {
      incomingCall = null;
      removeIncomingCallUI();
    }
  });

  call.on("error", error => {
    console.error(error);
    if (incomingCall === call) {
      incomingCall = null;
      removeIncomingCallUI();
    }
    showToast("Incoming call failed.");
  });
}

function removeIncomingCallUI() {
  $("incomingCallOverlay")?.remove();
}

async function startCall(video = false) {
  if (!currentContact || !peer) return showToast("Select a friend first.");
  if (!peer.open) return showToast("Your connection is not ready.");
  if (activeCall || incomingCall) return showToast("A call is already active.");
  if (!currentContact.peerId) return showToast("Friend Live ID is missing.");

  if (!navigator.mediaDevices?.getUserMedia) {
    return showToast("Calls require HTTPS and media permissions.");
  }

  const targetId = currentContact.peerId;

  try {
    showToast("Requesting microphone and camera permission...");

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: Boolean(video)
    });

    if (!peer || peer.destroyed || activeCall || incomingCall ||
        currentContact?.peerId !== targetId) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }

    localStream = stream;

    const call = peer.call(targetId, stream, {
      metadata: { video: Boolean(video) }
    });

    if (!call) throw new Error("Could not start call.");

    activeCall = call;

    if ($("callHeading")) {
      $("callHeading").textContent = video ? "Video Call" : "Voice Call";
    }

    if ($("callSubtext")) $("callSubtext").textContent = "Calling...";

    if ($("localStreamVideo")) {
      $("localStreamVideo").srcObject = video ? localStream : null;
      $("localStreamVideo").muted = true;
      if (video) $("localStreamVideo").play().catch(() => {});
    }

    openModal("callModal");
    setupCall(call);

    clearCallTimeout();
    callTimeout = setTimeout(() => {
      if (activeCall === call) {
        showToast("No answer. Call ended.");
        endActiveCall();
      }
    }, 45000);

  } catch (error) {
    console.error("Start call:", error);
    stopLocalStream();
    closeModal("callModal");
    showToast("Call failed: " + (error.message || "Unknown error"));
  }
}

async function receiveCall(call) {
  if (!call || activeCall) {
    call?.close();
    return;
  }

  try {
    const video = call.metadata?.video === true;

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Media devices are unavailable.");
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video
    });

    if (call.open === false || incomingCall && incomingCall !== call) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }

    localStream = stream;
    incomingCall = null;
    activeCall = call;

    call.answer(stream);

    if ($("callHeading")) {
      $("callHeading").textContent = video ? "Video Call" : "Voice Call";
    }

    if ($("callSubtext")) $("callSubtext").textContent = "Connecting...";

    if ($("localStreamVideo")) {
      $("localStreamVideo").srcObject = video ? stream : null;
      $("localStreamVideo").muted = true;
      if (video) $("localStreamVideo").play().catch(() => {});
    }

    openModal("callModal");
    setupCall(call);

  } catch (error) {
    console.error("Answer call:", error);
    incomingCall = null;

    try { call.close(); } catch {}
    stopLocalStream();
    removeIncomingCallUI();

    showToast("Could not answer call: " + error.message);
  }
}

function setupCall(call) {
  if (!call) return;

  call.on("stream", remoteStream => {
    clearCallTimeout();

    if ($("remoteStreamVideo")) {
      $("remoteStreamVideo").srcObject = remoteStream;
      $("remoteStreamVideo").play().catch(() => {});
    }

    if ($("callSubtext")) $("callSubtext").textContent = "Connected";
    showToast("Call connected.");
  });

  call.on("close", () => {
    if (activeCall !== call) return;

    activeCall = null;
    clearCallTimeout();
    stopLocalStream();
    closeModal("callModal");
    showToast("Call ended.");
  });

  call.on("error", error => {
    console.error("Call error:", error);

    if (activeCall === call) {
      activeCall = null;
      clearCallTimeout();
      stopLocalStream();
      closeModal("callModal");
    }

    showToast("Call connection error.");
  });
}

function toggleAudioTrack() {
  const track = localStream?.getAudioTracks()[0];
  if (!track) return showToast("Microphone is unavailable.");

  track.enabled = !track.enabled;
  showToast(track.enabled ? "Microphone on." : "Microphone muted.");
}

function toggleVideoTrack() {
  const track = localStream?.getVideoTracks()[0];
  if (!track) return showToast("Camera is unavailable in this voice call.");

  track.enabled = !track.enabled;
  showToast(track.enabled ? "Camera on." : "Camera off.");
}

function stopLocalStream() {
  if (localStream) {
    localStream.getTracks().forEach(track => {
      try { track.stop(); } catch (error) { console.warn(error); }
    });
    localStream = null;
  }

  ["localStreamVideo", "remoteStreamVideo"].forEach(id => {
    const video = $(id);
    if (video) {
      video.pause();
      video.srcObject = null;
    }
  });
}

function endActiveCall() {
  clearCallTimeout();

  const call = activeCall;
  const pending = incomingCall;

  activeCall = null;
  incomingCall = null;

  removeIncomingCallUI();

  try { call?.close(); } catch (error) { console.warn(error); }

  if (pending && pending !== call) {
    try { pending.close(); } catch (error) { console.warn(error); }
  }

  stopLocalStream();
  closeModal("callModal");
}

// 22. MENUS
function toggleAttachMenu() {
  showToast("Choose an attachment using the photo or document buttons.");
}

function toggleSidebarMenu() {
  showToast("Use the profile and theme buttons.");
}

// 23. ENTER TO SEND
function setupEnterToSend() {
  const input = $("textInput");
  if (!input) return;

  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendTextMessage();
    }
  });
}

// 24. TOAST
function showToast(message) {
  const toast = $("toast");

  if (!toast) {
    console.log(message);
    return;
  }

  toast.textContent = message;
  toast.classList.add("show");

  clearTimeout(toastTimer);

  toastTimer = setTimeout(() => {
    toast.classList.remove("show");
  }, 3000);
}

// 25. CLEANUP
window.addEventListener("beforeunload", () => {
  stopRealtime();
  clearCallTimeout();

  if (peer) peer.destroy();
  stopLocalStream();
});

// 26. HTML FUNCTION CONNECTIONS
Object.assign(window, {
  handleLogin: event => {
    event?.preventDefault();
    return isRegisterMode ? registerUser() : loginUser();
  },
  toggleAuthMode,
  signInWithGoogle,
  logoutUser,
  openProfilePanel,
  saveProfile,
  filterContacts,
  copyPeerId,
  connectPeer,
  openChat,
  showSidebar,
  sendTextMessage,
  handleImageUpload,
  handleDocUpload,
  toggleVoiceNote,
  createSnap,
  renderStatuses,
  toggleEmojiPicker,
  insertEmoji,
  toggleTheme,
  setLanguage,
  openModal,
  closeModal,
  openContactInfo,
  toggleChatMenu,
  startCall,
  toggleAudioTrack,
  toggleVideoTrack,
  endActiveCall,
  toggleAttachMenu,
  toggleSidebarMenu
});

console.log("PulseChat application loaded successfully.");

/* =====================================================
   PULSECHAT — NEW FEATURES ADD-ON
   Profile Photos • Notifications • Search
   Block • Report • Privacy
   Add this section BELOW your existing script.js code.
===================================================== */

// 1. NEW STORAGE
const PULSE_BLOCKED_KEY = "pulsechat_blocked_users_v1";

function getLocalBlockedUsers() {
  try {
    const data = JSON.parse(localStorage.getItem(PULSE_BLOCKED_KEY) || "[]");
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function saveLocalBlockedUsers(list) {
  localStorage.setItem(PULSE_BLOCKED_KEY, JSON.stringify(list));
}

function isContactBlocked(contact) {
  if (!contact) return false;

  return getLocalBlockedUsers().some(id =>
    id === contact.peerId || (contact.userId && id === contact.userId)
  );
}

// 2. PROFILE DATABASE SETUP
async function ensurePulseProfile(user) {
  if (!db || !user) return;

  const metadata = user.user_metadata || {};
  const defaultName =
    metadata.display_name ||
    metadata.full_name ||
    user.email?.split("@")[0] ||
    "PulseChat User";

  try {
    const { data: existing, error: readError } = await db
      .from("profiles")
      .select("*")
      .eq("id", user.id)
      .maybeSingle();

    if (readError) throw readError;

    const profile = {
      id: user.id,
      display_name: existing?.display_name || defaultName,
      username: existing?.username || metadata.username || null,
      bio: existing?.bio || metadata.bio || "",
      avatar_url: existing?.avatar_url || null,
      show_online: existing?.show_online ?? true,
      profile_visibility: existing?.profile_visibility || "public"
    };

    const { error } = await db
      .from("profiles")
      .upsert(profile, { onConflict: "id" });

    if (error) throw error;

    applyProfilePhoto(profile.avatar_url);

    if ($("profileBio")) {
      $("profileBio").value = profile.bio || "";
    }

    if ($("profileUsername")) {
      $("profileUsername").value = profile.username || "";
    }

    if ($("profileVisibility")) {
      $("profileVisibility").value = profile.profile_visibility;
    }

    if ($("showOnlineStatus")) {
      $("showOnlineStatus").checked = profile.show_online;
    }

  } catch (error) {
    console.error("Profile setup:", error);
    showToast("Could not load profile settings.");
  }
}

// Keep the original activation process and add profile loading.
const pulseOriginalActivateUser = activateUser;

activateUser = async function(user) {
  await pulseOriginalActivateUser(user);

  if (user && currentUser?.id === user.id) {
    await ensurePulseProfile(user);
    await loadPrivacySettings();
  }
};

// 3. PROFILE PHOTO DISPLAY
function applyProfilePhoto(url) {
  const avatarElements = [
    $("myAvatar"),
    $("profilePhotoPreview")
  ].filter(Boolean);

  avatarElements.forEach(element => {
    if (element.tagName === "IMG") {
      if (url) {
        element.src = url;
        element.classList.remove("hidden");
      }
      return;
    }

    if (url) {
      const image = document.createElement("img");
      image.src = url;
      image.alt = "Profile photo";
      image.style.width = "100%";
      image.style.height = "100%";
      image.style.objectFit = "cover";
      image.style.borderRadius = "50%";

      image.onerror = () => {
        element.textContent =
          (currentUser?.user_metadata?.display_name || "U")
            .charAt(0).toUpperCase();
      };

      element.replaceChildren(image);
    } else {
      const name =
        currentUser?.user_metadata?.display_name ||
        currentUser?.email?.split("@")[0] ||
        "U";

      element.textContent = name.charAt(0).toUpperCase();
    }
  });
}

// 4. UPLOAD PROFILE PHOTO
async function uploadProfilePhoto(event) {
  const file = event?.target?.files?.[0];

  if (!file || !currentUser || !db) return;

  const allowedTypes = [
    "image/jpeg",
    "image/png",
    "image/webp"
  ];

  if (!allowedTypes.includes(file.type)) {
    showToast("Choose a JPG, PNG or WEBP image.");
    event.target.value = "";
    return;
  }

  if (file.size > 2 * 1024 * 1024) {
    showToast("Profile photo must be smaller than 2 MB.");
    event.target.value = "";
    return;
  }

  const extension = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp"
  }[file.type];

  const fileName =
    currentUser.id + "/" +
    (crypto.randomUUID?.() || Date.now()) +
    "." + extension;

  try {
    showToast("Uploading profile photo...");

    const { error: uploadError } = await db.storage
      .from("profile-photos")
      .upload(fileName, file, {
        contentType: file.type,
        upsert: false
      });

    if (uploadError) throw uploadError;

    const { data } = db.storage
      .from("profile-photos")
      .getPublicUrl(fileName);

    const photoUrl = data?.publicUrl;

    if (!photoUrl) {
      throw new Error("Could not create photo URL.");
    }

    const { error: updateError } = await db
      .from("profiles")
      .upsert({
        id: currentUser.id,
        avatar_url: photoUrl
      }, { onConflict: "id" });

    if (updateError) throw updateError;

    applyProfilePhoto(photoUrl);

    showToast("Profile photo updated.");

  } catch (error) {
    console.error("Photo upload:", error);
    showToast(error.message || "Photo upload failed.");
  } finally {
    event.target.value = "";
  }
}

// 5. PRIVACY SETTINGS
async function loadPrivacySettings() {
  if (!currentUser || !db) return;

  try {
    const { data, error } = await db
      .from("profiles")
      .select("profile_visibility, show_online")
      .eq("id", currentUser.id)
      .maybeSingle();

    if (error) throw error;

    if ($("profileVisibility")) {
      $("profileVisibility").value =
        data?.profile_visibility || "public";
    }

    if ($("showOnlineStatus")) {
      $("showOnlineStatus").checked =
        data?.show_online ?? true;
    }

  } catch (error) {
    console.error("Privacy settings:", error);
  }
}

async function savePrivacySettings() {
  if (!currentUser || !db) {
    showToast("Please sign in first.");
    return;
  }

  const visibility = $("profileVisibility")?.value || "public";
  const showOnline = $("showOnlineStatus")?.checked ?? true;

  if (!["public", "contacts", "private"].includes(visibility)) {
    showToast("Invalid privacy setting.");
    return;
  }

  try {
    const { error } = await db
      .from("profiles")
      .upsert({
        id: currentUser.id,
        profile_visibility: visibility,
        show_online: showOnline
      }, { onConflict: "id" });

    if (error) throw error;

    closeModal("privacyModal");
    showToast("Privacy settings saved.");

  } catch (error) {
    console.error("Save privacy:", error);
    showToast(error.message || "Could not save privacy settings.");
  }
}

// 6. NOTIFICATIONS
async function enableNotifications() {
  if (!("Notification" in window)) {
    showToast("Notifications are not supported by this browser.");
    return;
  }

  try {
    const permission = await Notification.requestPermission();

    const status = $("notificationStatus");

    if (permission === "granted") {
      if (status) status.textContent = "Notifications enabled";
      showToast("Notifications enabled.");
    } else if (permission === "denied") {
      if (status) status.textContent = "Notifications blocked in browser settings";
      showToast("Notifications are blocked by your browser.");
    } else {
      if (status) status.textContent = "Notifications not enabled";
      showToast("Notification permission was not granted.");
    }

  } catch (error) {
    console.error("Notifications:", error);
    showToast("Could not enable notifications.");
  }
}

function notifyPulseChat(title, body) {
  if (!("Notification" in window)) return;
  if (Notification.permission !== "granted") return;
  if (!document.hidden) return;

  try {
    new Notification(title, {
      body: body || "You have a new message.",
      icon: "./icon-192.png"
    });
  } catch (error) {
    console.warn("Notification error:", error);
  }
}

// Add notifications to the existing PeerJS message handler.
const pulseOriginalReceivePeerMessage = receivePeerMessage;

receivePeerMessage = function(peerId, data) {
  const contact = contacts.find(item => item.peerId === peerId);

  if (contact && isContactBlocked(contact)) {
    showToast("Message ignored: this contact is blocked.");
    return;
  }

  pulseOriginalReceivePeerMessage(peerId, data);

  if (contact && currentContact?.peerId !== peerId) {
    notifyPulseChat(
      "New PulseChat message",
      "You received a new message."
    );
  }
};

// 7. CHAT MESSAGE SEARCH
function toggleMessageSearch() {
  const bar = $("messageSearchBar");
  if (!bar) {
    showToast("Search bar is not available.");
    return;
  }

  bar.classList.toggle("hidden");

  if (!bar.classList.contains("hidden")) {
    $("messageSearchInput")?.focus();
  } else {
    clearMessageSearch();
  }
}

function searchMessages() {
  const query =
    $("messageSearchInput")?.value.trim().toLowerCase() || "";

  const feed = $("messagesFeed");
  if (!feed) return;

  feed.querySelectorAll(".message").forEach(message => {
    const text = message.textContent.toLowerCase();
    message.style.display = text.includes(query) ? "" : "none";
  });
}

function clearMessageSearch() {
  const input = $("messageSearchInput");
  if (input) input.value = "";

  searchMessages();
}

// Add a search button to the chat header if one does not exist.
function addChatSearchButton() {
  const header = $("chatTopbar");
  if (!header || $("pulseSearchButton")) return;

  const actions = header.querySelector(".chat-actions") || header;

  const button = document.createElement("button");
  button.id = "pulseSearchButton";
  button.type = "button";
  button.textContent = "Search";
  button.title = "Search messages";
  button.addEventListener("click", toggleMessageSearch);

  actions.appendChild(button);
}

document.addEventListener("DOMContentLoaded", () => {
  addChatSearchButton();

  const searchInput = $("messageSearchInput");
  if (searchInput) {
    searchInput.addEventListener("input", searchMessages);
  }
});

// Re-apply search after opening a conversation.
const pulseOriginalOpenChat = openChat;

openChat = function(contact) {
  pulseOriginalOpenChat(contact);
  clearMessageSearch();
};

// 8. BLOCK CURRENT CONTACT
async function blockCurrentContact() {
  if (!currentUser || !currentContact) {
    showToast("Select a contact first.");
    return;
  }

  const contact = currentContact;

  if (isContactBlocked(contact)) {
    showToast("This contact is already blocked.");
    return;
  }

  try {
    // Save a local block for this device.
    const blocked = getLocalBlockedUsers();

    if (!blocked.includes(contact.peerId)) {
      blocked.push(contact.peerId);
    }

    if (contact.userId && !blocked.includes(contact.userId)) {
      blocked.push(contact.userId);
    }

    saveLocalBlockedUsers(blocked);

    // Save a cloud block when the contact has a PulseChat user ID.
    if (contact.userId && db) {
      const { error } = await db
        .from("user_blocks")
        .upsert({
          owner_id: currentUser.id,
          blocked_id: contact.userId
        }, { onConflict: "owner_id,blocked_id" });

      if (error) {
        console.error("Cloud block:", error);
        showToast("Blocked on this device, but cloud block failed.");
      } else {
        showToast("Contact blocked.");
      }
    } else {
      showToast("Contact blocked on this device.");
    }

    const connectionList =
      peer?.connections?.[contact.peerId] || [];

    connectionList.forEach(connection => {
      try { connection.close(); } catch {}
    });

    closeModal("contactInfoModal");
    renderContacts();

  } catch (error) {
    console.error("Block contact:", error);
    showToast("Could not block this contact.");
  }
}

// 9. BLOCKED USERS LIST
async function openBlockedUsers() {
  const container = $("blockedUsersList");

  if (!container) {
    showToast("Blocked users panel is unavailable.");
    return;
  }

  container.replaceChildren();

  const localBlocked = getLocalBlockedUsers();
  let cloudBlocked = [];

  if (currentUser && db) {
    try {
      const { data, error } = await db
        .from("user_blocks")
        .select("blocked_id, created_at")
        .eq("owner_id", currentUser.id);

      if (error) throw error;

      cloudBlocked = (data || []).map(item => item.blocked_id);

    } catch (error) {
      console.error("Blocked users:", error);
      showToast("Could not load cloud blocked users.");
    }
  }

  const allBlocked = [...new Set([...localBlocked, ...cloudBlocked])];

  if (!allBlocked.length) {
    const empty = document.createElement("p");
    empty.textContent = "You have no blocked users.";
    container.appendChild(empty);
    openModal("blockedUsersModal");
    return;
  }

  for (const id of allBlocked) {
    let name = "Blocked user";

    const contact = contacts.find(item =>
      item.peerId === id || item.userId === id
    );

    if (contact?.name) name = contact.name;

    if (currentUser && db && id !== contact?.peerId) {
      try {
        const { data } = await db
          .from("profiles")
          .select("display_name, username")
          .eq("id", id)
          .maybeSingle();

        if (data?.display_name) name = data.display_name;
        else if (data?.username) name = "@" + data.username;
      } catch {
        // Keep the fallback name.
      }
    }

    const row = document.createElement("div");
    row.className = "blocked-user-item";

    const label = document.createElement("span");
    label.textContent = name;

    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Unblock";
    button.addEventListener("click", () => unblockUser(id));

    row.append(label, button);
    container.appendChild(row);
  }

  openModal("blockedUsersModal");
}

// 10. UNBLOCK USER
async function unblockUser(id) {
  if (!id) return;

  try {
    const updated = getLocalBlockedUsers().filter(item => item !== id);
    saveLocalBlockedUsers(updated);

    if (currentUser && db) {
      const { error } = await db
        .from("user_blocks")
        .delete()
        .eq("owner_id", currentUser.id)
        .eq("blocked_id", id);

      if (error) {
        console.error("Cloud unblock:", error);
      }
    }

    showToast("User unblocked.");
    openBlockedUsers();

  } catch (error) {
    console.error("Unblock:", error);
    showToast("Could not unblock user.");
  }
}

// 11. REPORT CONTACT
function reportCurrentContact() {
  if (!currentContact) {
    showToast("Select a contact first.");
    return;
  }

  closeModal("contactInfoModal");
  openModal("reportModal");
}

// 12. SUBMIT REPORT
async function submitUserReport() {
  if (!currentUser || !db || !currentContact) {
    showToast("Please sign in and select a contact.");
    return;
  }

  if (!currentContact.userId) {
    showToast("This contact is not linked to a PulseChat account. A report cannot be submitted.");
    return;
  }

  if (currentContact.userId === currentUser.id) {
    showToast("You cannot report your own account.");
    return;
  }

  const reason = $("reportReason")?.value;
  const details = $("reportDetails")?.value.trim() || "";

  if (!reason) {
    showToast("Please select a report reason.");
    return;
  }

  try {
    const { error } = await db
      .from("user_reports")
      .insert({
        reporter_id: currentUser.id,
        reported_id: currentContact.userId,
        reason,
        details
      });

    if (error) throw error;

    if ($("reportDetails")) $("reportDetails").value = "";

    closeModal("reportModal");
    showToast("Report submitted.");

  } catch (error) {
    console.error("Submit report:", error);
    showToast(error.message || "Could not submit report.");
  }
}

// 13. BLOCK CHECK BEFORE SENDING
const pulseOriginalSendTextMessage = sendTextMessage;

sendTextMessage = async function() {
  if (currentContact && isContactBlocked(currentContact)) {
    showToast("You cannot message a blocked contact.");
    return;
  }

  return pulseOriginalSendTextMessage();
};

// 14. BLOCK CHECK BEFORE SENDING FILES
const pulseOriginalSendMediaFile = sendMediaFile;

sendMediaFile = function(file, type) {
  if (currentContact && isContactBlocked(currentContact)) {
    showToast("You cannot send files to a blocked contact.");
    return;
  }

  return pulseOriginalSendMediaFile(file, type);
};

// 15. BLOCK CHECK BEFORE CALLING
const pulseOriginalStartCall = startCall;

startCall = async function(video = false) {
  if (currentContact && isContactBlocked(currentContact)) {
    showToast("You cannot call a blocked contact.");
    return;
  }

  return pulseOriginalStartCall(video);
};

// 16. CONNECT NEW HTML BUTTONS
Object.assign(window, {
  uploadProfilePhoto,
  enableNotifications,
  toggleMessageSearch,
  searchMessages,
  clearMessageSearch,
  savePrivacySettings,
  blockCurrentContact,
  openBlockedUsers,
  unblockUser,
  reportCurrentContact,
  submitUserReport
});

console.log("PulseChat new features loaded.");
