
"use strict";

/* =========================================
   PULSECHAT — MAIN APPLICATION
   Supabase Auth + Cloud Messages + Realtime
   PeerJS + Media Sharing + Calls + Profile
========================================= */

// 1. SUPABASE CONFIGURATION
const SUPABASE_URL = "https://rtcgsqsitvuvtuybrmpr.supabase.co";
const SUPABASE_KEY = "sb_publishable__9VPhBJDuGhOEfK4yeJpfg_2lJxtXSM";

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

const STORAGE_CONTACTS = "pulsechat_contacts_v1";
const STORAGE_STATUS = "pulsechat_status_v1";

const MAX_FILE_SIZE = 1024 * 1024;

// 2. INITIALIZATION
document.addEventListener("DOMContentLoaded", async () => {
  try {
    if (!window.supabase?.createClient) {
      throw new Error("Supabase library not loaded.");
    }

    db = window.supabase.createClient(
      SUPABASE_URL,
      SUPABASE_KEY
    );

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

        stopRealtime();
        destroyPeer();
        showScreen("authScreen");
      }
    });

  } catch (error) {
    console.error("Initialization error:", error);
    showToast(error.message || "Application initialization failed.");
  }
});

// 3. SCREEN MANAGEMENT
function showScreen(screenId) {
  ["authScreen", "mainApp", "adminPanel"].forEach(id => {
    const element = $(id);

    if (element) {
      element.classList.toggle("hidden", id !== screenId);
    }
  });
}

// 4. AUTH FORM
function setupAuthForm() {
  const form = $("authForm");
  if (!form) return;

  form.addEventListener("submit", async event => {
    event.preventDefault();

    if (isRegisterMode) {
      await registerUser();
    } else {
      await loginUser();
    }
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
    : isRegisterMode
      ? "Create Account"
      : "Sign In";
}

// 5. REGISTER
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
    setAuthMessage(
      "Username must contain 3-24 letters, numbers or underscores.",
      true
    );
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
        data: {
          display_name: name,
          username
        }
      }
    });

    if (error) throw error;

    if (data.session && data.user) {
      await activateUser(data.user);
    } else {
      setAuthMessage(
        "Account created. Please confirm your email, then sign in."
      );
    }

  } catch (error) {
    setAuthMessage(error.message, true);
  } finally {
    setAuthLoading(false);
  }
}

// 6. LOGIN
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
      email,
      password
    });

    if (error) throw error;

    await activateUser(data.user);

  } catch (error) {
    setAuthMessage(error.message, true);
  } finally {
    setAuthLoading(false);
  }
}

// 7. AUTH MODE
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

// 8. GOOGLE LOGIN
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

// 9. ACTIVATE USER
async function activateUser(user) {
  if (!user || !db) return;

  if (activatedUserId === user.id) return;

  activatedUserId = user.id;
  currentUser = user;

  const metadata = user.user_metadata || {};

  const name =
    metadata.display_name ||
    metadata.full_name ||
    user.email?.split("@")[0] ||
    "PulseChat User";

  if ($("myDisplayName")) {
    $("myDisplayName").textContent = name;
  }

  if ($("myAvatar")) {
    $("myAvatar").textContent = name.charAt(0).toUpperCase();
  }

  if ($("profileDisplayName")) {
    $("profileDisplayName").value = name;
  }

  if ($("profileUsername")) {
    $("profileUsername").value = metadata.username || "";
  }

  if ($("profileUserId")) {
    $("profileUserId").textContent = "User ID: " + user.id;
  }

  showScreen("mainApp");

  renderContacts();
  renderStatuses();

  startPeer();
  subscribeMessages();

  if ($("networkBadge")) {
    $("networkBadge").textContent = "Online";
  }
}

// 10. LOGOUT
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
    peer.destroy();
    peer = null;
  }
}

// 11. PROFILE
function openProfilePanel() {
  if (!currentUser) return;

  const metadata = currentUser.user_metadata || {};

  if ($("profileDisplayName")) {
    $("profileDisplayName").value =
      metadata.display_name || metadata.full_name || "";
  }

  if ($("profileUsername")) {
    $("profileUsername").value = metadata.username || "";
  }

  if ($("profileBio")) {
    $("profileBio").value = metadata.bio || "";
  }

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

    if ($("myDisplayName")) {
      $("myDisplayName").textContent = name;
    }

    if ($("myAvatar")) {
      $("myAvatar").textContent = name.charAt(0).toUpperCase();
    }

    closeModal("profilePanel");
    showToast("Profile updated.");

  } catch (error) {
    showToast(error.message);
  }
}

// 12. LOCAL CONTACTS
function loadLocalContacts() {
  try {
    const saved = JSON.parse(
      localStorage.getItem(STORAGE_CONTACTS) || "[]"
    );

    contacts = Array.isArray(saved) ? saved : [];

  } catch {
    contacts = [];
  }
}

function saveLocalContacts() {
  localStorage.setItem(
    STORAGE_CONTACTS,
    JSON.stringify(contacts)
  );
}

function addContact(contact) {
  if (!contact?.peerId) return;

  const existing = contacts.find(
    item => item.peerId === contact.peerId
  );

  if (existing) {
    Object.assign(existing, contact);
  } else {
    contacts.push(contact);
  }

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
    avatar.textContent =
      (contact.name || "U").charAt(0).toUpperCase();

    const info = document.createElement("div");
    info.className = "contact-info";

    const title = document.createElement("h4");
    title.textContent = contact.name || "Unknown User";

    const preview = document.createElement("p");
    preview.textContent =
      contact.lastMessage || contact.peerId;

    info.append(title, preview);
    item.append(avatar, info);

    item.addEventListener("click", () => openChat(contact));

    container.appendChild(item);
  });
}

function filterContacts() {
  const search = $("contactSearch")?.value.toLowerCase() || "";

  document.querySelectorAll(".contact-item").forEach(item => {
    item.style.display =
      item.textContent.toLowerCase().includes(search)
        ? "flex"
        : "none";
  });
}

// 13. PEERJS
function startPeer() {
  if (!currentUser || typeof Peer === "undefined") {
    if ($("networkBadge")) {
      $("networkBadge").textContent = "PeerJS unavailable";
    }
    return;
  }

  destroyPeer();

  peer = new Peer(undefined, {
    debug: 1
  });

  peer.on("open", id => {
    if ($("peerIdDisplay")) {
      $("peerIdDisplay").textContent = id;
    }

    if ($("networkBadge")) {
      $("networkBadge").textContent = "Online";
    }
  });

  peer.on("connection", connection => {
    setupPeerConnection(connection);
  });

  // Incoming call now opens an Accept / Reject window.
  peer.on("call", call => {
    showIncomingCall(call);
  });

  peer.on("error", error => {
    console.error("Peer error:", error);
    showToast("Connection error: " + error.type);
  });

  peer.on("disconnected", () => {
    if ($("networkBadge")) {
      $("networkBadge").textContent = "Reconnecting...";
    }

    if (peer && !peer.destroyed) {
      peer.reconnect();
    }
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

  if (!friendId) {
    showToast("Enter a Live ID.");
    return;
  }

  if (!peer || !peer.open) {
    showToast("Your connection is not ready.");
    return;
  }

  if (friendId === peer.id) {
    showToast("You cannot connect to yourself.");
    return;
  }

  const existing = contacts.find(
    contact => contact.peerId === friendId
  );

  if (existing) {
    openChat(existing);
  }

  const connection = peer.connect(friendId, {
    reliable: true
  });

  setupPeerConnection(connection);

  addContact({
    peerId: friendId,
    name: existing?.name || "PulseChat Friend",
    lastMessage: "Connecting..."
  });

  if ($("friendPeerInput")) {
    $("friendPeerInput").value = "";
  }

  showToast("Connecting to friend...");
}

// 14. PEER CONNECTION
function setupPeerConnection(connection) {
  if (!connection) return;

  connection.on("open", () => {
    const existing = contacts.find(
      contact => contact.peerId === connection.peer
    );

    if (!existing) {
      addContact({
        peerId: connection.peer,
        name: "PulseChat Friend",
        lastMessage: "Connected"
      });
    }

    showToast("Friend connected.");
  });

  connection.on("data", data => {
    receivePeerMessage(connection.peer, data);
  });

  connection.on("close", () => {
    showToast("Friend disconnected.");
  });

  connection.on("error", error => {
    console.error(error);
    showToast("Peer connection failed.");
  });
}

function getConnection() {
  if (!peer || !currentContact) return null;

  const connections = peer.connections[currentContact.peerId] || [];

  return connections.find(connection => connection.open) || null;
}

// 15. OPEN CHAT
function openChat(contact) {
  if (!contact) return;

  currentContact = contact;

  $("chatEmpty")?.classList.add("hidden");
  $("chatTopbar")?.classList.remove("hidden");
  $("messagesFeed")?.classList.remove("hidden");
  $("composer")?.classList.remove("hidden");

  if ($("activePeerName")) {
    $("activePeerName").textContent = contact.name || "Friend";
  }

  if ($("activePeerAvatar")) {
    $("activePeerAvatar").textContent =
      (contact.name || "U").charAt(0).toUpperCase();
  }

  if ($("activePeerStatus")) {
    $("activePeerStatus").textContent = "Peer connection";
  }

  $("appShell")?.classList.add("chat-open");
  $("mainApp")?.classList.add("chat-open");

  if ($("messagesFeed")) {
    $("messagesFeed").innerHTML = "";
  }

  renderContacts();
  renderLocalMessages(contact);
  loadCloudMessages(contact);
}

function showSidebar() {
  $("mainApp")?.classList.remove("chat-open");
  $("appShell")?.classList.remove("chat-open");
}

// 16. LOCAL MESSAGE HISTORY
function localMessageKey(contact) {
  return "pulse_history_" + contact.peerId;
}

function getLocalMessages(contact) {
  try {
    const saved = JSON.parse(
      localStorage.getItem(localMessageKey(contact)) || "[]"
    );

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

// 17. MESSAGE DISPLAY
function displayMessage(message) {
  const feed = $("messagesFeed");
  if (!feed || !message) return;

  const bubble = document.createElement("div");

  bubble.className =
    "message " +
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

  } else if (
    (message.type === "document" || message.type === "voice") &&
    message.content
  ) {
    const link = document.createElement("a");

    link.href = message.content;
    link.download =
      message.fileName ||
      (message.type === "voice" ? "voice-message.webm" : "document");

    link.textContent =
      message.type === "voice"
        ? "Download voice message"
        : "Download " + (message.fileName || "document");

    link.style.color = "inherit";
    link.style.textDecoration = "underline";

    content.appendChild(link);

  } else {
    content.textContent = message.content || "";
  }

  const time = document.createElement("span");
  time.className = "message-time";

  time.textContent = new Date(
    message.created_at || Date.now()
  ).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });

  bubble.append(content, time);
  feed.appendChild(bubble);

  feed.scrollTop = feed.scrollHeight;
}

// 18. SEND TEXT MESSAGE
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
    connection.send({
      type: "text",
      content,
      created_at: message.created_at
    });
  }

  if (currentContact.userId) {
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

// 19. RECEIVE PEER MESSAGE
function receivePeerMessage(peerId, data) {
  if (!data || typeof data !== "object") return;

  const contact = contacts.find(
    item => item.peerId === peerId
  );

  if (!contact) return;

  if (!["text", "image", "document", "voice"].includes(data.type)) {
    return;
  }

  if (typeof data.content !== "string") return;

  const message = {
    sender: "other",
    type: data.type,
    content: data.content,
    fileName: data.fileName || "",
    created_at: data.created_at || new Date().toISOString()
  };

  saveLocalMessage(contact, message);

  contact.lastMessage =
    data.type === "text"
      ? data.content
      : "Media message";

  saveLocalContacts();
  renderContacts();

  if (currentContact?.peerId === peerId) {
    displayMessage(message);
  } else {
    showToast("New message from " + contact.name);
  }
}

// 20. CLOUD MESSAGE HISTORY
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

    const localMessages = getLocalMessages(contact);

    data.forEach(row => {
      const duplicate = localMessages.some(message =>
        message.content === row.content &&
        message.created_at === row.created_at
      );

      if (duplicate) return;

      displayMessage({
        sender: row.sender_id === currentUser.id ? "me" : "other",
        type: "text",
        content: row.content,
        created_at: row.created_at
      });
    });

  } catch (error) {
    console.error("Message history:", error);
    showToast("Could not load cloud messages.");
  }
}

// 21. REALTIME MESSAGES
function subscribeMessages() {
  if (!currentUser || !db) return;

  stopRealtime();

  realtimeChannel = db
    .channel("pulse-messages-" + currentUser.id)
    .on(
      "postgres_changes",
      {
        event: "INSERT",
        schema: "public",
        table: "messages"
      },
      payload => {
        const row = payload.new;

        if (!row || row.sender_id === currentUser.id) return;

        const contact = contacts.find(
          item => item.userId === row.sender_id
        );

        if (!contact) return;

        const message = {
          sender: "other",
          type: "text",
          content: row.content,
          created_at: row.created_at
        };

        const duplicate = getLocalMessages(contact).some(item =>
          item.content === message.content &&
          item.created_at === message.created_at
        );

        if (!duplicate) {
          saveLocalMessage(contact, message);
        }

        contact.lastMessage = row.content;

        saveLocalContacts();
        renderContacts();

        if (currentContact?.userId === row.sender_id) {
          if (!duplicate) displayMessage(message);
        } else {
          showToast("New cloud message received.");
        }
      }
    )
    .subscribe();
}

function stopRealtime() {
  if (realtimeChannel && db) {
    db.removeChannel(realtimeChannel);
    realtimeChannel = null;
  }
}

// 22. FILE VALIDATION
function validateFile(file) {
  if (!file) return false;

  if (file.size > MAX_FILE_SIZE) {
    showToast("File must be smaller than 1 MB.");
    return false;
  }

  return true;
}

// 23. IMAGE TRANSFER
function handleImageUpload(event) {
  const file = event.target.files?.[0];

  if (!file) return;

  if (!currentContact) {
    showToast("Select a conversation.");
    event.target.value = "";
    return;
  }

  if (!file.type.startsWith("image/")) {
    showToast("Please select an image.");
    event.target.value = "";
    return;
  }

  if (!validateFile(file)) {
    event.target.value = "";
    return;
  }

  const connection = getConnection();

  if (!connection) {
    showToast("Friend must be connected.");
    event.target.value = "";
    return;
  }

  const reader = new FileReader();

  reader.onload = () => {
    const message = {
      sender: "me",
      type: "image",
      content: reader.result,
      created_at: new Date().toISOString()
    };

    connection.send({
      type: "image",
      content: reader.result,
      created_at: message.created_at
    });

    saveLocalMessage(currentContact, message);
    displayMessage(message);

    currentContact.lastMessage = "Photo";
    saveLocalContacts();
    renderContacts();

    showToast("Image sent.");
  };

  reader.onerror = () => showToast("Could not read image.");

  reader.readAsDataURL(file);
  event.target.value = "";
}

// 24. DOCUMENT TRANSFER
function handleDocUpload(event) {
  const file = event.target.files?.[0];

  if (!file) return;

  if (!currentContact) {
    showToast("Select a conversation.");
    event.target.value = "";
    return;
  }

  if (!validateFile(file)) {
    event.target.value = "";
    return;
  }

  const connection = getConnection();

  if (!connection) {
    showToast("Friend must be connected.");
    event.target.value = "";
    return;
  }

  const reader = new FileReader();

  reader.onload = () => {
    const message = {
      sender: "me",
      type: "document",
      content: reader.result,
      fileName: file.name,
      created_at: new Date().toISOString()
    };

    connection.send({
      type: "document",
      content: reader.result,
      fileName: file.name,
      created_at: message.created_at
    });

    saveLocalMessage(currentContact, message);
    displayMessage(message);

    currentContact.lastMessage = "Document";
    saveLocalContacts();
    renderContacts();

    showToast("Document sent.");
  };

  reader.onerror = () => showToast("Could not read document.");

  reader.readAsDataURL(file);
  event.target.value = "";
}

// 25. VOICE RECORDING
async function toggleVoiceNote() {
  if (!currentContact) {
    showToast("Select a conversation.");
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined") {
    showToast("Voice recording is not supported.");
    return;
  }

  if (mediaRecorder?.state === "recording") {
    mediaRecorder.stop();
    return;
  }

  try {
    const connection = getConnection();

    if (!connection) {
      showToast("Friend must be connected.");
      return;
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true
    });

    voiceChunks = [];

    mediaRecorder = new MediaRecorder(stream);

    mediaRecorder.ondataavailable = event => {
      if (event.data.size > 0) {
        voiceChunks.push(event.data);
      }
    };

    mediaRecorder.onstop = async () => {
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
        const message = {
          sender: "me",
          type: "voice",
          content: reader.result,
          created_at: new Date().toISOString()
        };

        const activeConnection = getConnection();

        if (!activeConnection) {
          showToast("Friend disconnected.");
          return;
        }

        activeConnection.send({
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

// 26. STATUS
function getStatuses() {
  try {
    const saved = JSON.parse(
      localStorage.getItem(STORAGE_STATUS) || "[]"
    );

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
    now - status.createdAt < 24 * 60 * 60 * 1000
  );

  localStorage.setItem(
    STORAGE_STATUS,
    JSON.stringify(statuses)
  );

  statuses.forEach(status => {
    const item = document.createElement("div");
    item.className = "snap-item";

    const avatar = document.createElement("div");
    avatar.className = "snap-avatar";
    avatar.textContent =
      (status.name || "U").charAt(0).toUpperCase();

    const name = document.createElement("span");
    name.textContent = status.name || "User";

    item.append(avatar, name);

    item.onclick = () => {
      showToast(status.text || "Status");
    };

    container.appendChild(item);
  });
}

function createSnap() {
  if (!currentUser) return;

  const text = $("snapText")?.value.trim();

  if (!text) {
    showToast("Write something for your status.");
    return;
  }

  const statuses = getStatuses();

  statuses.unshift({
    id: crypto.randomUUID(),
    name:
      currentUser.user_metadata?.display_name ||
      currentUser.email?.split("@")[0] ||
      "User",
    text,
    createdAt: Date.now()
  });

  localStorage.setItem(
    STORAGE_STATUS,
    JSON.stringify(statuses)
  );

  if ($("snapText")) {
    $("snapText").value = "";
  }

  renderStatuses();
  closeModal("createSnapModal");

  showToast("Status saved on this device.");
}

// 27. EMOJI
function toggleEmojiPicker() {
  $("emojiPicker")?.classList.toggle("hidden");
}

function insertEmoji(emoji) {
  const input = $("textInput");
  if (!input) return;

  input.value += emoji;
  input.focus();
}

// 28. THEME
function toggleTheme() {
  currentTheme = currentTheme === "dark" ? "light" : "dark";

  localStorage.setItem("pulse_theme", currentTheme);

  applyTheme();
}

function applyTheme() {
  document.body.classList.toggle(
    "dark",
    currentTheme === "dark"
  );
}

// 29. LANGUAGE
function setLanguage(language) {
  currentLanguage = "en";

  const root = $("htmlRoot") || document.documentElement;

  root.lang = "en";
  root.dir = "ltr";

  if ($("contactSearch")) {
    $("contactSearch").placeholder = "Search people...";
  }

  document.querySelectorAll(".languages button").forEach(button => {
    button.classList.toggle(
      "active",
      button.textContent.trim() === "English"
    );
  });
}

// 30. MODALS
function openModal(id) {
  $(id)?.classList.add("active");
}

function closeModal(id) {
  $(id)?.classList.remove("active");
}

function openContactInfo() {
  if (!currentContact) return;

  if ($("contactInfoName")) {
    $("contactInfoName").textContent =
      currentContact.name || "Friend";
  }

  if ($("contactInfoId")) {
    $("contactInfoId").textContent =
      currentContact.peerId || "";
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

// 31. CALLS — IMPROVED INCOMING / OUTGOING CALLS

function clearCallTimeout() {
  if (callTimeout) {
    clearTimeout(callTimeout);
    callTimeout = null;
  }
}

function showIncomingCall(call) {
  if (!call) return;

  // Reject a second incoming call while another call is active.
  if (activeCall || incomingCall) {
    call.close();
    return;
  }

  incomingCall = call;

  const callerName =
    currentContact?.peerId === call.peer
      ? currentContact.name
      : "PulseChat user";

  const isVideo = call.metadata?.video === true;

  // Create incoming-call interface.
  let overlay = $("incomingCallOverlay");

  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "incomingCallOverlay";

    overlay.style.cssText = `
      position:fixed;
      inset:0;
      z-index:99999;
      display:flex;
      align-items:center;
      justify-content:center;
      background:rgba(0,0,0,.72);
      padding:20px;
    `;

    document.body.appendChild(overlay);
  }

  overlay.innerHTML = `
    <div style="
      width:100%;
      max-width:360px;
      background:#ffffff;
      color:#111827;
      border-radius:18px;
      padding:28px 22px;
      text-align:center;
      box-shadow:0 20px 60px rgba(0,0,0,.3);
      font-family:Arial,sans-serif;
    ">
      <div style="
        width:68px;
        height:68px;
        border-radius:50%;
        background:#e8f5ee;
        color:#008f68;
        display:flex;
        align-items:center;
        justify-content:center;
        margin:0 auto 15px;
        font-size:28px;
      ">${isVideo ? "📹" : "☎"}</div>

      <h2 style="margin:0 0 8px;font-size:21px;">
        Incoming ${isVideo ? "Video" : "Voice"} Call
      </h2>

      <p style="margin:0 0 22px;color:#64748b;">
        ${escapeCallText(callerName)}
      </p>

      <div style="display:flex;gap:12px;justify-content:center;">
        <button id="acceptIncomingCall" style="
          border:0;
          border-radius:10px;
          padding:13px 20px;
          background:#00a884;
          color:white;
          font-weight:700;
          cursor:pointer;
        ">Accept</button>

        <button id="rejectIncomingCall" style="
          border:0;
          border-radius:10px;
          padding:13px 20px;
          background:#ef4444;
          color:white;
          font-weight:700;
          cursor:pointer;
        ">Reject</button>
      </div>
    </div>
  `;

  $("acceptIncomingCall")?.addEventListener("click", () => {
    if (incomingCall !== call) return;

    removeIncomingCallUI();
    receiveCall(call);
  });

  $("rejectIncomingCall")?.addEventListener("click", () => {
    if (incomingCall !== call) return;

    incomingCall = null;
    call.close();
    removeIncomingCallUI();

    showToast("Call rejected.");
  });

  // If the caller cancels before the user answers.
  call.on("close", () => {
    if (incomingCall === call) {
      incomingCall = null;
      removeIncomingCallUI();
    }
  });

  call.on("error", error => {
    console.error("Incoming call error:", error);

    if (incomingCall === call) {
      incomingCall = null;
      removeIncomingCallUI();
    }

    showToast("Incoming call failed.");
  });
}

function escapeCallText(value) {
  return String(value || "PulseChat user").replace(
    /[&<>"']/g,
    char => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[char]
  );
}

function removeIncomingCallUI() {
  $("incomingCallOverlay")?.remove();
}

async function startCall(video = false) {
  if (!currentContact || !peer) {
    showToast("Select a friend first.");
    return;
  }

  if (!peer.open) {
    showToast("Your connection is not ready.");
    return;
  }

  if (activeCall || incomingCall) {
    showToast("A call is already active.");
    return;
  }

  if (!currentContact.peerId) {
    showToast("Friend Live ID is missing.");
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    showToast("Calls require HTTPS and media permissions.");
    return;
  }

  try {
    showToast("Requesting microphone and camera permission...");

    localStream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: Boolean(video)
    });

    // The user may have changed state while permission was requested.
    if (!peer || peer.destroyed) {
      stopLocalStream();
      throw new Error("Peer connection is unavailable.");
    }

    const call = peer.call(
      currentContact.peerId,
      localStream,
      {
        metadata: {
          video: Boolean(video)
        }
      }
    );

    if (!call) {
      throw new Error("Could not start call.");
    }

    activeCall = call;

    if ($("callHeading")) {
      $("callHeading").textContent =
        video ? "Video Call" : "Voice Call";
    }

    if ($("callSubtext")) {
      $("callSubtext").textContent = "Calling...";
    }

    if ($("localStreamVideo")) {
      $("localStreamVideo").srcObject =
        video ? localStream : null;

      if (video) {
        $("localStreamVideo").muted = true;
        $("localStreamVideo").play().catch(() => {});
      }
    }

    openModal("callModal");
    setupCall(call);

    // End unanswered calls after 45 seconds.
    clearCallTimeout();

    callTimeout = setTimeout(() => {
      if (activeCall === call) {
        showToast("No answer. Call ended.");
        endActiveCall();
      }
    }, 45000);

  } catch (error) {
    console.error("Start call error:", error);

    if (activeCall) {
      activeCall.close();
    }

    activeCall = null;
    stopLocalStream();
    closeModal("callModal");

    showToast("Call failed: " + (error.message || "Unknown error"));
  }
}

async function receiveCall(call) {
  if (!call) return;

  if (activeCall) {
    call.close();
    return;
  }

  try {
    const video = call.metadata?.video === true;

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Media devices are unavailable.");
    }

    localStream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video
    });

    // The incoming call might have ended while permissions were requested.
    if (call.open === false) {
      stopLocalStream();
      incomingCall = null;
      return;
    }

    incomingCall = null;
    activeCall = call;

    call.answer(localStream);

    if ($("callHeading")) {
      $("callHeading").textContent =
        video ? "Video Call" : "Voice Call";
    }

    if ($("callSubtext")) {
      $("callSubtext").textContent = "Connecting...";
    }

    if ($("localStreamVideo")) {
      $("localStreamVideo").srcObject =
        video ? localStream : null;

      if (video) {
        $("localStreamVideo").muted = true;
        $("localStreamVideo").play().catch(() => {});
      }
    }

    openModal("callModal");
    setupCall(call);

  } catch (error) {
    console.error("Answer call error:", error);

    incomingCall = null;

    try {
      call.close();
    } catch {}

    stopLocalStream();
    removeIncomingCallUI();

    showToast(
      "Could not answer call: " +
      (error.message || "Permission unavailable.")
    );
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

    if ($("callSubtext")) {
      $("callSubtext").textContent = "Connected";
    }

    showToast("Call connected.");
  });

  call.on("close", () => {
    if (activeCall === call) {
      activeCall = null;
      clearCallTimeout();
      stopLocalStream();
      closeModal("callModal");
      showToast("Call ended.");
    }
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
  if (!localStream) {
    showToast("No active call.");
    return;
  }

  const track = localStream.getAudioTracks()[0];

  if (track) {
    track.enabled = !track.enabled;

    showToast(
      track.enabled ? "Microphone on." : "Microphone muted."
    );
  } else {
    showToast("Microphone is unavailable.");
  }
}

function toggleVideoTrack() {
  if (!localStream) {
    showToast("No active call.");
    return;
  }

  const track = localStream.getVideoTracks()[0];

  if (track) {
    track.enabled = !track.enabled;

    showToast(
      track.enabled ? "Camera on." : "Camera off."
    );
  } else {
    showToast("Camera is unavailable in this voice call.");
  }
}

function stopLocalStream() {
  if (localStream) {
    localStream.getTracks().forEach(track => {
      try {
        track.stop();
      } catch (error) {
        console.warn("Could not stop media track:", error);
      }
    });

    localStream = null;
  }

  if ($("localStreamVideo")) {
    $("localStreamVideo").pause();
    $("localStreamVideo").srcObject = null;
  }

  if ($("remoteStreamVideo")) {
    $("remoteStreamVideo").pause();
    $("remoteStreamVideo").srcObject = null;
  }
}

function endActiveCall() {
  clearCallTimeout();

  const call = activeCall;
  const pendingCall = incomingCall;

  activeCall = null;
  incomingCall = null;

  removeIncomingCallUI();

  if (call) {
    try {
      call.close();
    } catch (error) {
      console.warn("Call close error:", error);
    }
  }

  if (pendingCall && pendingCall !== call) {
    try {
      pendingCall.close();
    } catch (error) {
      console.warn("Incoming call close error:", error);
    }
  }

  stopLocalStream();
  closeModal("callModal");
}

// 32. SIDEBAR AND ATTACHMENTS
function toggleAttachMenu() {
  showToast(
    "Choose an attachment using the photo or document buttons."
  );
}

function toggleSidebarMenu() {
  showToast("Use the profile and theme buttons.");
}

// 33. ENTER TO SEND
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

// 34. TOAST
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

// 35. CLEANUP
window.addEventListener("beforeunload", () => {
  stopRealtime();
  clearCallTimeout();

  if (peer) {
    peer.destroy();
  }

  stopLocalStream();
});

// 36. HTML FUNCTION CONNECTIONS
Object.assign(window, {
  handleLogin: event => {
    event?.preventDefault();

    return isRegisterMode
      ? registerUser()
      : loginUser();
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
