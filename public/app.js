import {
  compressImageFile,
  PRESET_AVATARS,
  randomGuestProfile,
  renderAvatarInto,
} from "/avatars.js";
import { MediaEditor } from "/editor.js";
import {
  decryptBinaryChunk,
  decryptEnvelope,
  deriveRoomSecrets,
  deriveSharedDmKey,
  detectSensitiveText,
  encryptBinaryChunk,
  encryptEnvelope,
  generateSaltHex,
  getOrCreateEcdhIdentity,
} from "/crypto.js";
import { buildZipBlob, estimateZipSize } from "/zip.js";
import { syncWifzyWorld } from "/worlds.js";

const COPY_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
const CHECK_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;
const MENU_DOTS_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5.5" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="12" cy="18.5" r="1.7"/></svg>`;
const REPLY_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>`;
const SELECT_LIST_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="14" height="14" rx="2.5"/><path d="m7.5 12 2.2 2.2 4.3-4.5"/><path d="M21 9v10a2 2 0 0 1-2 2H9"/></svg>`;
const TRASH_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>`;
const UNSEND_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>`;
const SELECT_CHECK_SVG = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;
const SAFE_DATA_IMAGE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

const MAX_FILE_BYTES = 200 * 1024 * 1024; // 200 MB
const CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB chunks

function sanitizeFileMeta(raw) {
  if (!raw || typeof raw !== "object") return null;
  const fileId = typeof raw.fileId === "string" ? raw.fileId.trim() : "";
  const totalChunks = Number(raw.totalChunks);
  const fileSize = Number(raw.fileSize);
  if (
    !/^[a-f0-9-]{36}$/i.test(fileId) ||
    !Number.isInteger(totalChunks) ||
    totalChunks < 1 ||
    totalChunks > 256 ||
    !Number.isFinite(fileSize) ||
    fileSize <= 0 ||
    fileSize > MAX_FILE_BYTES
  ) {
    return null;
  }
  const rawName = typeof raw.fileName === "string" ? raw.fileName : "file";
  const fileName =
    rawName.replace(/[\u0000-\u001f/\\]/g, "_").trim().slice(0, 180) || "file";
  const rawMime = typeof raw.mimeType === "string" ? raw.mimeType.trim() : "";
  const mimeType =
    /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(rawMime) && rawMime.length <= 120
      ? rawMime
      : "application/octet-stream";
  return { fileId, fileName, mimeType, fileSize, totalChunks };
}

function getOrCreateSessionHex(storageKey) {
  let val = sessionStorage.getItem(storageKey);
  if (!val) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    val = Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    sessionStorage.setItem(storageKey, val);
  }
  return val;
}

function getOrCreateLocalHex(storageKey) {
  let val = localStorage.getItem(storageKey);
  if (!val) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    val = Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    localStorage.setItem(storageKey, val);
  }
  return val;
}

function loadCreatedRoomIds() {
  try {
    const raw = localStorage.getItem("wifidrop_created_rooms");
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

function saveCreatedRoomIds(set) {
  try {
    localStorage.setItem("wifidrop_created_rooms", JSON.stringify(Array.from(set).slice(-50)));
  } catch {
    // Ignore quota errors
  }
}

function getOrCreateClientId() {
  let id = sessionStorage.getItem("wifidrop_client_id");
  if (!id) {
    id = crypto.randomUUID();
    sessionStorage.setItem("wifidrop_client_id", id);
  }
  return id;
}

function loadDmLastRead(clientId) {
  try {
    const raw = sessionStorage.getItem(`wifidrop_dm_read:${clientId}`);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveDmLastRead(clientId, mapObj) {
  try {
    sessionStorage.setItem(`wifidrop_dm_read:${clientId}`, JSON.stringify(mapObj));
  } catch {
    // Ignore quota errors
  }
}

function loadReadMentionIds(clientId) {
  try {
    const raw = sessionStorage.getItem(`wifidrop_mentions_read:${clientId}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

function saveReadMentionIds(clientId, set) {
  try {
    sessionStorage.setItem(
      `wifidrop_mentions_read:${clientId}`,
      JSON.stringify(Array.from(set).slice(-200))
    );
  } catch {
    // Ignore quota errors
  }
}

function loadDismissedIdSet(clientId, keyPrefix) {
  try {
    const raw = sessionStorage.getItem(`${keyPrefix}:${clientId}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

function saveDismissedIdSet(clientId, keyPrefix, set) {
  try {
    sessionStorage.setItem(
      `${keyPrefix}:${clientId}`,
      JSON.stringify(Array.from(set).slice(-300))
    );
  } catch {
    // Ignore quota errors
  }
}

function loadHdPreference() {
  try {
    return localStorage.getItem("wifidrop_hd_images") === "1";
  } catch {
    return false;
  }
}

function saveHdPreference(enabled) {
  try {
    localStorage.setItem("wifidrop_hd_images", enabled ? "1" : "0");
  } catch {
    // Ignore storage errors
  }
}

const BASE_DOCUMENT_TITLE = document.title;
const initialClientId = getOrCreateClientId();

const state = {
  clientId: initialClientId,
  viewerToken: getOrCreateSessionHex("wifidrop_viewer_token"),
  senderToken: getOrCreateSessionHex("wifidrop_sender_token"),
  creatorToken: getOrCreateLocalHex("wifidrop_creator_token"),
  createdRooms: loadCreatedRoomIds(),
  profile: null,
  draftAvatar: PRESET_AVATARS[0].id,
  mode: "public",
  activePrivateRoom: null,
  activeRooms: [],
  roomSearchQuery: "",
  kickedMembers: [],
  unlockedRooms: new Map(),
  pendingJoinRoom: null,
  createKeyMode: "pin4",
  createAccessScope: "wifi",
  createIdleTtlChoice: "15",
  createMessageTtlChoice: "15",
  createShowTimers: false,
  prevValidProfile: null,
  pendingSend: null,
  pendingSensitivePublic: null,
  ws: null,
  reconnectTimer: null,
  pingTimer: null,
  reconnectAttempts: 0,
  devices: 1,
  ecdh: null,
  sharedDmKeys: new Map(),
  members: [],
  knownPeers: new Map(),
  dmPeer: null,
  dms: [],
  dmLastRead: loadDmLastRead(initialClientId),
  readMentionIds: loadReadMentionIds(initialClientId),
  dismissedMentionIds: loadDismissedIdSet(initialClientId, "wifidrop_mentions_cleared"),
  dismissedDmIds: loadDismissedIdSet(initialClientId, "wifidrop_dms_cleared"),
  hiddenMsgIds: loadDismissedIdSet(initialClientId, "wifidrop_deleted_for_me"),
  pendingUnsends: new Map(),
  pendingRoomDeletes: new Map(),
  messages: [],
  mentionState: null,
  mentionCandidates: [],
  mentionActiveIdx: 0,
  keepPinnedToBottom: true,
  unreadBelowCount: 0,
  autoScrollUntil: 0,
  draftMentions: new Map(),
  expandedLongMsgIds: new Set(),
  isSelectMode: false,
  hdImages: loadHdPreference(),
  selectedMsgIds: new Set(),
  openMenuMsgId: null,
  openMenuTriggerEl: null,
  activePopover: null,
  openingPopoverTick: false,
  isUploading: false,
  isVerifyingRoom: false,
  uploadCtrl: null,
  replyTo: null,
};

const els = {
  popoverBackdrop: document.getElementById("popoverBackdrop"),
  themeMenuBtn: document.getElementById("themeMenuBtn"),
  themeDrawer: document.getElementById("themeDrawer"),
  openInfoBtn: document.getElementById("openInfoBtn"),
  infoModal: document.getElementById("infoModal"),
  closeInfoModalBtn: document.getElementById("closeInfoModalBtn"),
  infoGotItBtn: document.getElementById("infoGotItBtn"),
  wifzySecretsBtn: document.getElementById("wifzySecretsBtn"),
  wifzySecretsModal: document.getElementById("wifzySecretsModal"),
  closeWifzySecretsModalBtn: document.getElementById("closeWifzySecretsModalBtn"),
  wifzySecretsDoneBtn: document.getElementById("wifzySecretsDoneBtn"),
  secretCmdBtns: Array.from(document.querySelectorAll(".secret-cmd-btn[data-secret-cmd]")),
  roomStatusPill: document.getElementById("roomStatusPill"),
  privateLockIcon: document.getElementById("privateLockIcon"),
  roomStatusTitle: document.getElementById("roomStatusTitle"),
  onlineCountLabel: document.getElementById("onlineCountLabel"),
  backToPublicBtn: document.getElementById("backToPublicBtn"),
  deleteActiveRoomBtn: document.getElementById("deleteActiveRoomBtn"),
  notificationsBtn: document.getElementById("notificationsBtn"),
  bellBadge: document.getElementById("bellBadge"),
  profileTriggerBtn: document.getElementById("profileTriggerBtn"),
  headerAvatarSlot: document.getElementById("headerAvatarSlot"),
  headerProfileName: document.getElementById("headerProfileName"),
  chatFeed: document.getElementById("chatFeed"),
  scrollBottomBtn: document.getElementById("scrollBottomBtn"),
  scrollBottomBadge: document.getElementById("scrollBottomBadge"),
  uploadProgressWrap: document.getElementById("uploadProgressWrap"),
  uploadProgressLabel: document.getElementById("uploadProgressLabel"),
  uploadProgressPct: document.getElementById("uploadProgressPct"),
  uploadProgressFill: document.getElementById("uploadProgressFill"),
  uploadPauseBtn: document.getElementById("uploadPauseBtn"),
  uploadCancelBtn: document.getElementById("uploadCancelBtn"),
  mediaUploadInput: document.getElementById("mediaUploadInput"),
  fileUploadInput: document.getElementById("fileUploadInput"),
  folderUploadInput: document.getElementById("folderUploadInput"),
  attachFileBtn: document.getElementById("attachFileBtn"),
  attachMenu: document.getElementById("attachMenu"),
  attachGalleryOpt: document.getElementById("attachGalleryOpt"),
  attachFilesOpt: document.getElementById("attachFilesOpt"),
  attachFolderOpt: document.getElementById("attachFolderOpt"),
  pasteClipboardBtn: document.getElementById("pasteClipboardBtn"),
  composerPill: document.getElementById("composerPill"),
  replyBar: document.getElementById("replyBar"),
  replyBarSender: document.getElementById("replyBarSender"),
  replyBarPreview: document.getElementById("replyBarPreview"),
  cancelReplyBtn: document.getElementById("cancelReplyBtn"),
  selectBar: document.getElementById("selectBar"),
  selectCountLabel: document.getElementById("selectCountLabel"),
  selectAllMsgsBtn: document.getElementById("selectAllMsgsBtn"),
  deleteSelectedBtn: document.getElementById("deleteSelectedBtn"),
  cancelSelectBtn: document.getElementById("cancelSelectBtn"),
  msgActionMenu: document.getElementById("msgActionMenu"),
  messageInput: document.getElementById("messageInput"),
  mentionMenu: document.getElementById("mentionMenu"),
  mentionList: document.getElementById("mentionList"),
  sendBtn: document.getElementById("sendBtn"),
  openPrivateChatsBtn: document.getElementById("openPrivateChatsBtn"),

  // Profile Modal
  profileModal: document.getElementById("profileModal"),
  closeProfileModalBtn: document.getElementById("closeProfileModalBtn"),
  profileNameInput: document.getElementById("profileNameInput"),
  profileError: document.getElementById("profileError"),
  avatarPickerRow: document.getElementById("avatarPickerRow"),
  customAvatarInput: document.getElementById("customAvatarInput"),
  addCustomAvatarBtn: document.getElementById("addCustomAvatarBtn"),
  guestProfileBtn: document.getElementById("guestProfileBtn"),
  saveProfileBtn: document.getElementById("saveProfileBtn"),

  // Rooms Popover & Sub-Views
  roomsModal: document.getElementById("roomsModal"),
  roomsListView: document.getElementById("roomsListView"),
  roomsJoinView: document.getElementById("roomsJoinView"),
  roomsCreateView: document.getElementById("roomsCreateView"),
  openCreateRoomBtn: document.getElementById("openCreateRoomBtn"),
  closeRoomsModalBtn: document.getElementById("closeRoomsModalBtn"),
  refreshRoomsBtn: document.getElementById("refreshRoomsBtn"),
  roomSearchInput: document.getElementById("roomSearchInput"),
  clearRoomSearchBtn: document.getElementById("clearRoomSearchBtn"),
  activeRoomsGrid: document.getElementById("activeRoomsGrid"),

  // Enter Key Sub-View
  closeEnterKeyBtn: document.getElementById("closeEnterKeyBtn"),
  enterKeyRoomLabel: document.getElementById("enterKeyRoomLabel"),
  joinPinRow: document.getElementById("joinPinRow"),
  joinPassphraseWrap: document.getElementById("joinPassphraseWrap"),
  joinPassphraseInput: document.getElementById("joinPassphraseInput"),
  enterKeyError: document.getElementById("enterKeyError"),
  cancelEnterKeyBtn: document.getElementById("cancelEnterKeyBtn"),
  submitEnterKeyBtn: document.getElementById("submitEnterKeyBtn"),

  // Create Room Sub-View
  closeCreateRoomBtn: document.getElementById("closeCreateRoomBtn"),
  newRoomNameInput: document.getElementById("newRoomNameInput"),
  createAccessScopeDropdown: document.getElementById("createAccessScopeDropdown"),
  accessScopeDropdownBtn: document.getElementById("accessScopeDropdownBtn"),
  accessScopeLabel: document.getElementById("accessScopeLabel"),
  accessScopeMenu: document.getElementById("accessScopeMenu"),
  createIdleTtlDropdown: document.getElementById("createIdleTtlDropdown"),
  idleTtlDropdownBtn: document.getElementById("idleTtlDropdownBtn"),
  idleTtlLabel: document.getElementById("idleTtlLabel"),
  idleTtlMenu: document.getElementById("idleTtlMenu"),
  customIdleTtlWrap: document.getElementById("customIdleTtlWrap"),
  customIdleTtlInput: document.getElementById("customIdleTtlInput"),
  createMsgTtlDropdown: document.getElementById("createMsgTtlDropdown"),
  msgTtlDropdownBtn: document.getElementById("msgTtlDropdownBtn"),
  msgTtlLabel: document.getElementById("msgTtlLabel"),
  msgTtlMenu: document.getElementById("msgTtlMenu"),
  customMsgTtlWrap: document.getElementById("customMsgTtlWrap"),
  customMsgTtlInput: document.getElementById("customMsgTtlInput"),
  customMsgTtlOptionSub: document.getElementById("customMsgTtlOptionSub"),
  customMsgTtlHint: document.getElementById("customMsgTtlHint"),
  createShowTimersDropdown: document.getElementById("createShowTimersDropdown"),
  showTimersDropdownBtn: document.getElementById("showTimersDropdownBtn"),
  showTimersLabel: document.getElementById("showTimersLabel"),
  showTimersMenu: document.getElementById("showTimersMenu"),
  createKeyModeDropdown: document.getElementById("createKeyModeDropdown"),
  keyModeDropdownBtn: document.getElementById("keyModeDropdownBtn"),
  keyModeLabel: document.getElementById("keyModeLabel"),
  keyModeMenu: document.getElementById("keyModeMenu"),
  advancedOptionsBtn: document.getElementById("advancedOptionsBtn"),
  advancedOptionsPanel: document.getElementById("advancedOptionsPanel"),
  createPinRow: document.getElementById("createPinRow"),
  createPassphraseWrap: document.getElementById("createPassphraseWrap"),
  createPassphraseInput: document.getElementById("createPassphraseInput"),
  createRoomError: document.getElementById("createRoomError"),
  cancelCreateRoomBtn: document.getElementById("cancelCreateRoomBtn"),
  submitCreateRoomBtn: document.getElementById("submitCreateRoomBtn"),

  // Active Members & Notifications Popovers
  membersModal: document.getElementById("membersModal"),
  closeMembersModalBtn: document.getElementById("closeMembersModalBtn"),
  membersList: document.getElementById("membersList"),
  kickedMembersSection: document.getElementById("kickedMembersSection"),
  kickedCountBadge: document.getElementById("kickedCountBadge"),
  kickedMembersList: document.getElementById("kickedMembersList"),
  notificationsModal: document.getElementById("notificationsModal"),
  markAllReadBtn: document.getElementById("markAllReadBtn"),
  clearAllNotifsBtn: document.getElementById("clearAllNotifsBtn"),
  closeNotificationsModalBtn: document.getElementById("closeNotificationsModalBtn"),
  notifPushBar: document.getElementById("notifPushBar"),
  notifPushText: document.getElementById("notifPushText"),
  enablePushNotifsBtn: document.getElementById("enablePushNotifsBtn"),
  notificationsList: document.getElementById("notificationsList"),
  mediaEditorModal: document.getElementById("mediaEditorModal"),
  zipNameModal: document.getElementById("zipNameModal"),
  zipNameSubtitle: document.getElementById("zipNameSubtitle"),
  zipNameInput: document.getElementById("zipNameInput"),
  closeZipNameModalBtn: document.getElementById("closeZipNameModalBtn"),
  cancelZipNameBtn: document.getElementById("cancelZipNameBtn"),
  confirmZipNameBtn: document.getElementById("confirmZipNameBtn"),
  aiSearchModal: document.getElementById("aiSearchModal"),
  aiSearchInput: document.getElementById("aiSearchInput"),
  closeAiSearchModalBtn: document.getElementById("closeAiSearchModalBtn"),
  cancelAiSearchBtn: document.getElementById("cancelAiSearchBtn"),
  confirmAiSearchBtn: document.getElementById("confirmAiSearchBtn"),
  aiSearchHint: document.getElementById("aiSearchHint"),
  aiEngineBtns: Array.from(document.querySelectorAll("[data-search-engine]")),

  // Secret Warning & Lightbox
  secretWarningModal: document.getElementById("secretWarningModal"),
  secretWarningText: document.getElementById("secretWarningText"),
  cancelSecretBtn: document.getElementById("cancelSecretBtn"),
  secretToPrivateBtn: document.getElementById("secretToPrivateBtn"),
  postPublicAnywayBtn: document.getElementById("postPublicAnywayBtn"),
  imageLightbox: document.getElementById("imageLightbox"),
  downloadLightboxBtn: document.getElementById("downloadLightboxBtn"),
  closeLightboxBtn: document.getElementById("closeLightboxBtn"),
  lightboxImg: document.getElementById("lightboxImg"),
  lightboxVideo: document.getElementById("lightboxVideo"),
  toast: document.getElementById("toast"),
};

const mediaEditor = new MediaEditor({
  modal: document.getElementById("mediaEditorModal"),
  modalCard: document.querySelector("#mediaEditorModal .editor-modal-card"),
  titleEl: document.getElementById("editorModalTitle"),
  stageEl: document.querySelector("#mediaEditorModal .editor-stage"),
  canvas: document.getElementById("editorCanvas"),
  closeBtn: document.getElementById("editorCloseBtn"),
  cancelBtn: document.getElementById("editorCancelBtn"),
  skipBtn: document.getElementById("editorSkipBtn"),
  applyBtn: document.getElementById("editorApplyBtn"),
  toolCropBtn: document.getElementById("editorToolCropBtn"),
  toolPanBtn: document.getElementById("editorToolPanBtn"),
  toolDrawBtn: document.getElementById("editorToolDrawBtn"),
  rotateBtn: document.getElementById("editorRotateBtn"),
  flipBtn: document.getElementById("editorFlipBtn"),
  undoBtn: document.getElementById("editorUndoBtn"),
  resetBtn: document.getElementById("editorResetBtn"),
  hdBtn: document.getElementById("editorHdBtn"),
  onHdChange: (nextHd) => {
    state.hdImages = Boolean(nextHd);
    saveHdPreference(state.hdImages);
    showToast(
      state.hdImages
        ? "HD on — sent file keeps full quality"
        : "HD off — compact preview for small images"
    );
  },
  zoomOutBtn: document.getElementById("editorZoomOutBtn"),
  zoomResetBtn: document.getElementById("editorZoomResetBtn"),
  zoomInBtn: document.getElementById("editorZoomInBtn"),
  aspectRow: document.getElementById("editorAspectRow"),
  aspectBtns: Array.from(document.querySelectorAll(".editor-aspect-btn")),
  drawSubbar: document.getElementById("editorDrawSubbar"),
  colorRow: document.getElementById("editorColorRow"),
  markupColorDot: document.getElementById("editorMarkupColorDot"),
  brushSlider: document.getElementById("editorBrushSlider"),
  brushPreview: document.getElementById("editorBrushPreview"),
  eraserBtn: document.getElementById("editorEraserBtn"),
  videoTrimBar: document.getElementById("editorVideoTrimBar"),
  playPauseBtn: document.getElementById("editorPlayPauseBtn"),
  trimStartInput: document.getElementById("editorTrimStart"),
  trimEndInput: document.getElementById("editorTrimEnd"),
  trimLabel: document.getElementById("editorTrimLabel"),
  exportStatus: document.getElementById("editorExportStatus"),
});

let toastTimer = null;
function hideToast() {
  clearTimeout(toastTimer);
  els.toast.classList.add("hidden");
  els.toast.classList.remove("has-action");
}

function showToast(msg, options = {}) {
  const { actionLabel = "", onAction = null, duration } = options || {};
  els.toast.innerHTML = "";
  const msgEl = document.createElement("span");
  msgEl.className = "toast-msg";
  msgEl.textContent = msg;
  els.toast.appendChild(msgEl);

  const hasAction = Boolean(actionLabel && typeof onAction === "function");
  els.toast.classList.toggle("has-action", hasAction);
  if (hasAction) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toast-undo-btn";
    btn.textContent = actionLabel;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      hideToast();
      onAction();
    });
    els.toast.appendChild(btn);
  } else {
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "toast-close-btn";
    closeBtn.setAttribute("aria-label", "Dismiss notification");
    closeBtn.title = "Dismiss";
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      hideToast();
    });
    els.toast.appendChild(closeBtn);
  }

  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  const timeoutMs = typeof duration === "number" ? duration : hasAction ? 5500 : 2600;
  toastTimer = setTimeout(hideToast, timeoutMs);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getFileExtension(name) {
  const parts = String(name || "").split(".");
  if (parts.length < 2) return "FILE";
  const ext = parts.pop().toUpperCase().slice(0, 5);
  return ext || "FILE";
}

function formatSentTime(ts) {
  if (!ts) return "";
  return new Date(ts).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/* ==================== Theme & Appearance ==================== */
const LEGACY_THEME_MAP = {
  emerald: "matcha",
  cyan: "blueprint",
  amber: "clay",
  crimson: "clay",
  amethyst: "plum",
  cyberpunk: "plum",
  slate: "mono",
};
const IS_WIFZY =
  document.documentElement.getAttribute("data-site") === "wifzy" ||
  /^wifzy\./i.test(location.hostname || "");
if (IS_WIFZY) {
  document.documentElement.setAttribute("data-site", "wifzy");
}
const WIFZY_POP_THEMES = ["electric", "citrus", "berry", "lagoon", "candy"];
const WIFZY_POP_LABELS = {
  electric: "Aurora",
  citrus: "Sunset",
  berry: "Sakura",
  lagoon: "Lagoon",
  candy: "Candy",
  gold: "Gold",
  forest: "Forest",
  ocean: "Ocean",
  space: "Space",
  ember: "Ember",
};
function isWifzySecretUnlocked() {
  if (!IS_WIFZY) return false;
  try {
    return localStorage.getItem("wifidrop_wifzy_secret") === "1";
  } catch {
    return false;
  }
}
function isWifzyWorldUnlocked(key) {
  if (!IS_WIFZY) return false;
  try {
    return localStorage.getItem(`wifidrop_wifzy_${key}`) === "1";
  } catch {
    return false;
  }
}
const VALID_THEMES = new Set([
  "paper",
  "matcha",
  "blueprint",
  "clay",
  "plum",
  "sepia",
  "mono",
  ...(IS_WIFZY ? WIFZY_POP_THEMES : []),
  ...(isWifzySecretUnlocked() ? ["gold"] : []),
  ...(isWifzyWorldUnlocked("forest") ? ["forest"] : []),
  ...(isWifzyWorldUnlocked("ocean") ? ["ocean"] : []),
  ...(isWifzyWorldUnlocked("space") ? ["space"] : []),
  ...(isWifzyWorldUnlocked("ember") ? ["ember"] : []),
]);

function spawnWifzyConfetti(originEl = null, palette = null, count = 40, customOrigin = null) {
  if (!IS_WIFZY) return;
  const layer = document.createElement("div");
  layer.className = "wifzy-confetti-layer";
  const colors =
    palette || ["#7c3aed", "#2dd4bf", "#f25c54", "#ff927a", "#ff5da2", "#e879f9", "#38bdf8", "#ffd85e"];
  const rect = originEl?.getBoundingClientRect?.();
  const originX = customOrigin
    ? customOrigin.x
    : rect
    ? rect.left + rect.width / 2
    : window.innerWidth / 2;
  const originY = customOrigin
    ? customOrigin.y
    : rect
    ? rect.top + rect.height / 2
    : window.innerHeight * 0.42;

  for (let i = 0; i < count; i += 1) {
    const bit = document.createElement("span");
    bit.className = "wifzy-confetti-bit";
    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
    const dist = 100 + Math.random() * 210;
    const dx = Math.round(Math.cos(angle) * dist);
    const dy = Math.round(Math.sin(angle) * dist - 55);
    const shape = i % 3;
    bit.style.setProperty("--bw", shape === 0 ? "13px" : shape === 1 ? "9px" : "10px");
    bit.style.setProperty("--bh", shape === 0 ? "5px" : shape === 1 ? "9px" : "10px");
    bit.style.setProperty("--br", shape === 1 ? "50%" : "2px");
    bit.style.setProperty("--dur", `${(1.1 + Math.random() * 0.45).toFixed(2)}s`);
    bit.style.setProperty("--x", `${Math.round(originX)}px`);
    bit.style.setProperty("--y", `${Math.round(originY)}px`);
    bit.style.setProperty("--dx", `${dx}px`);
    bit.style.setProperty("--dy", `${dy}px`);
    bit.style.setProperty("--rot", `${Math.round((Math.random() - 0.5) * 900)}deg`);
    bit.style.setProperty("--c", colors[i % colors.length]);
    layer.appendChild(bit);
  }
  document.body.appendChild(layer);
  setTimeout(() => layer.remove(), 1650);
}

function spawnWifzyGoldRain() {
  if (!IS_WIFZY) return;
  const layer = document.createElement("div");
  layer.className = "wifzy-gold-rain";
  const shades = ["#fff4b8", "#ffd85e", "#f5c542", "#e8b020", "#d19304", "#ffffff"];
  for (let i = 0; i < 56; i += 1) {
    const f = document.createElement("span");
    f.className = "wifzy-gold-flake";
    const shape = i % 3;
    f.style.setProperty("--gx", `${Math.round(Math.random() * 100)}%`);
    f.style.setProperty("--gw", shape === 0 ? "12px" : shape === 1 ? "8px" : "10px");
    f.style.setProperty("--gh", shape === 0 ? "5px" : shape === 1 ? "8px" : "10px");
    f.style.setProperty("--gr", shape === 1 ? "50%" : "2px");
    f.style.setProperty("--gc", shades[i % shades.length]);
    f.style.setProperty("--gdx", `${Math.round((Math.random() - 0.5) * 140)}px`);
    f.style.setProperty("--grot", `${Math.round((Math.random() - 0.5) * 960)}deg`);
    f.style.setProperty("--gd", `${(1.8 + Math.random() * 1.4).toFixed(2)}s`);
    f.style.setProperty("--gdelay", `${(Math.random() * 0.55).toFixed(2)}s`);
    layer.appendChild(f);
  }
  document.body.appendChild(layer);
  setTimeout(() => layer.remove(), 3900);
}

function getWifzyThemeCycleList() {
  return VALID_THEMES.has("gold") ? [...WIFZY_POP_THEMES, "gold"] : [...WIFZY_POP_THEMES];
}

function launchWifzyPopEasterEgg(originEl = null) {
  if (!IS_WIFZY) return;
  const cycle = getWifzyThemeCycleList();
  const current = normalizeThemeName(document.documentElement.getAttribute("data-theme") || "paper");
  const curIdx = cycle.indexOf(current);
  const nextTheme = cycle[(curIdx + 1) % cycle.length];
  applyAppearance({ theme: nextTheme });
  if (nextTheme === "gold") {
    spawnWifzyGoldRain();
  } else {
    spawnWifzyConfetti(originEl, null, 40);
  }
}

function unlockWifzySecretTheme() {
  if (!IS_WIFZY) return;
  VALID_THEMES.add("gold");
  document.documentElement.setAttribute("data-secret-unlocked", "true");
  try {
    localStorage.setItem("wifidrop_wifzy_secret", "1");
  } catch {
    // Ignore storage errors
  }
  applyAppearance({ theme: "gold" });
  spawnWifzyGoldRain();
}

function syncWifzyActiveWorld() {
  const root = document.documentElement;
  syncWifzyWorld({
    isWifzy: IS_WIFZY,
    theme: root.getAttribute("data-theme") || "paper",
    mode: root.getAttribute("data-mode") || "dark",
  });
}

function unlockWifzyWorldTheme(name, burstPalette, originEl = null) {
  if (!IS_WIFZY) return;
  VALID_THEMES.add(name);
  document.documentElement.setAttribute(`data-${name}-unlocked`, "true");
  try {
    localStorage.setItem(`wifidrop_wifzy_${name}`, "1");
  } catch {
    // Ignore storage errors
  }
  applyAppearance({ theme: name });
  if (burstPalette?.length) {
    spawnWifzyConfetti(originEl, burstPalette, 42);
  }
}

let wifzyDiscoTimer = null;
function launchWifzyDisco() {
  if (!IS_WIFZY || wifzyDiscoTimer) return;
  const cycle = getWifzyThemeCycleList();
  const glowMap = {
    electric: "rgba(124, 58, 237, 0.55)",
    citrus: "rgba(242, 92, 84, 0.55)",
    berry: "rgba(236, 72, 153, 0.55)",
    lagoon: "rgba(20, 184, 166, 0.55)",
    candy: "rgba(217, 70, 239, 0.55)",
    gold: "rgba(255, 210, 77, 0.6)",
    forest: "rgba(56, 184, 90, 0.55)",
    ocean: "rgba(14, 197, 232, 0.55)",
    space: "rgba(139, 92, 246, 0.55)",
    ember: "rgba(255, 118, 42, 0.55)",
  };
  const vig = document.createElement("div");
  vig.className = "wifzy-disco-vignette";
  document.body.appendChild(vig);

  let step = 0;
  const tick = () => {
    const theme = cycle[step % cycle.length];
    applyAppearance({ theme });
    vig.style.setProperty("--dc", glowMap[theme] || "rgba(232, 121, 249, 0.5)");
    const sideX = step % 3 === 0 ? window.innerWidth * 0.15 : step % 3 === 1 ? window.innerWidth * 0.85 : window.innerWidth * 0.5;
    spawnWifzyConfetti(null, null, 24, { x: sideX, y: window.innerHeight * 0.35 });
    step += 1;
    if (step >= 10) {
      clearInterval(wifzyDiscoTimer);
      wifzyDiscoTimer = null;
      vig.remove();
    }
  };
  tick();
  wifzyDiscoTimer = setInterval(tick, 480);
}

function launchWifzyBarrelRoll() {
  if (!IS_WIFZY) return;
  const shell = document.querySelector(".chat-workspace");
  if (!shell) return;
  shell.classList.remove("wifzy-barrel-roll");
  void shell.offsetWidth;
  shell.classList.add("wifzy-barrel-roll");
  setTimeout(() => shell.classList.remove("wifzy-barrel-roll"), 1100);
}

const WIFZY_MAX_FX_PARTICLES = 300;
let wifzyFxLayer = null;
function getWifzyFxLayer() {
  if (!wifzyFxLayer || !wifzyFxLayer.isConnected) {
    wifzyFxLayer = document.createElement("div");
    wifzyFxLayer.className = "wifzy-float-layer";
    document.body.appendChild(wifzyFxLayer);
  }
  return wifzyFxLayer;
}

function trimWifzyFxOverflow(layer) {
  while (layer.children.length > WIFZY_MAX_FX_PARTICLES) {
    layer.firstElementChild?.remove();
  }
}

const wifzyScoreState = { bubbles: 0, drops: 0, flowers: 0 };
const wifzyScoreEnabled = { bubbles: false, drops: false, flowers: false };
let wifzyScoreDockEl = null;

function createWifzyScoreIconSvg(kind) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("aria-hidden", "true");
  if (kind === "bubbles") {
    const c = document.createElementNS(ns, "circle");
    c.setAttribute("cx", "10");
    c.setAttribute("cy", "10");
    c.setAttribute("r", "7");
    c.setAttribute("fill", "rgba(125,211,252,0.22)");
    c.setAttribute("stroke", "#e879f9");
    c.setAttribute("stroke-width", "1.6");
    const gl = document.createElementNS(ns, "ellipse");
    gl.setAttribute("cx", "7.5");
    gl.setAttribute("cy", "7.2");
    gl.setAttribute("rx", "2.1");
    gl.setAttribute("ry", "1.1");
    gl.setAttribute("fill", "#fff");
    gl.setAttribute("transform", "rotate(-32 7.5 7.2)");
    svg.appendChild(c);
    svg.appendChild(gl);
  } else if (kind === "drops") {
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", "M10 2.6 C10 2.6 4.4 9 4.4 12.6 a5.6 5.6 0 0 0 11.2 0 C15.6 9 10 2.6 10 2.6 Z");
    p.setAttribute("fill", "rgba(125,211,252,0.28)");
    p.setAttribute("stroke", "#7dd3fc");
    p.setAttribute("stroke-width", "1.4");
    const gl = document.createElementNS(ns, "ellipse");
    gl.setAttribute("cx", "8");
    gl.setAttribute("cy", "11.5");
    gl.setAttribute("rx", "1.1");
    gl.setAttribute("ry", "2.1");
    gl.setAttribute("fill", "rgba(255,255,255,0.85)");
    gl.setAttribute("transform", "rotate(-18 8 11.5)");
    svg.appendChild(p);
    svg.appendChild(gl);
  } else {
    for (let i = 0; i < 5; i += 1) {
      const petal = document.createElementNS(ns, "ellipse");
      petal.setAttribute("cx", "10");
      petal.setAttribute("cy", "5.2");
      petal.setAttribute("rx", "2.7");
      petal.setAttribute("ry", "4.0");
      petal.setAttribute("fill", "var(--emerald-400)");
      petal.setAttribute("transform", `rotate(${i * 72} 10 10)`);
      svg.appendChild(petal);
    }
    const core = document.createElementNS(ns, "circle");
    core.setAttribute("cx", "10");
    core.setAttribute("cy", "10");
    core.setAttribute("r", "2.1");
    core.setAttribute("fill", "#fff9e6");
    svg.appendChild(core);
  }
  return svg;
}

function ensureWifzyScoreDock() {
  if (wifzyScoreDockEl && wifzyScoreDockEl.isConnected) return wifzyScoreDockEl;
  const dock = document.createElement("div");
  dock.className = "wifzy-score-dock";
  dock.setAttribute("aria-hidden", "true");
  ["bubbles", "drops", "flowers"].forEach((kind) => {
    const pill = document.createElement("div");
    pill.className = `wifzy-score-pill is-${kind}`;
    pill.dataset.kind = kind;
    pill.appendChild(createWifzyScoreIconSvg(kind));
    const val = document.createElement("span");
    val.className = "wifzy-score-val";
    val.textContent = "0";
    pill.appendChild(val);
    dock.appendChild(pill);
  });
  document.body.appendChild(dock);
  wifzyScoreDockEl = dock;
  return dock;
}

function syncWifzyScoreDock() {
  const anyVisible = ["bubbles", "drops", "flowers"].some(
    (k) => wifzyScoreEnabled[k] || wifzyScoreState[k] > 0
  );
  if (!anyVisible) {
    if (wifzyScoreDockEl) {
      wifzyScoreDockEl.remove();
      wifzyScoreDockEl = null;
    }
    return;
  }
  const dock = ensureWifzyScoreDock();
  ["bubbles", "drops", "flowers"].forEach((k) => {
    const pill = dock.querySelector(`.wifzy-score-pill[data-kind="${k}"]`);
    if (!pill) return;
    const show = wifzyScoreEnabled[k] || wifzyScoreState[k] > 0;
    pill.classList.toggle("is-visible", show);
    const val = pill.querySelector(".wifzy-score-val");
    if (val) val.textContent = String(wifzyScoreState[k]);
  });
}

function showWifzyScorePill(kind) {
  if (!IS_WIFZY) return;
  wifzyScoreEnabled[kind] = true;
  syncWifzyScoreDock();
}

function bumpWifzyScore(kind) {
  if (!IS_WIFZY) return;
  wifzyScoreState[kind] += 1;
  wifzyScoreEnabled[kind] = true;
  syncWifzyScoreDock();
  const pill = wifzyScoreDockEl?.querySelector(`.wifzy-score-pill[data-kind="${kind}"]`);
  if (pill) {
    pill.classList.remove("is-bumped");
    void pill.offsetWidth;
    pill.classList.add("is-bumped");
  }
}

function resetWifzyScore() {
  wifzyScoreState.bubbles = 0;
  wifzyScoreState.drops = 0;
  wifzyScoreState.flowers = 0;
  wifzyScoreEnabled.bubbles = false;
  wifzyScoreEnabled.drops = false;
  wifzyScoreEnabled.flowers = false;
  syncWifzyScoreDock();
}

function clearWifzyFxParticle(el, { fromHover = false } = {}) {
  if (!el || el.dataset.clearing === "1") return;
  el.dataset.clearing = "1";
  if (fromHover) {
    if (el.classList.contains("wifzy-float-bubble")) {
      bumpWifzyScore("bubbles");
    } else if (el.classList.contains("wifzy-flower-bit") || el.classList.contains("wifzy-flower-stuck")) {
      bumpWifzyScore("flowers");
    }
  }
  const cs = getComputedStyle(el);
  const tf = cs.transform && cs.transform !== "none" ? cs.transform : "translate(-50%, -50%)";
  el.style.setProperty("--frozen-tf", tf);
  el.style.opacity = cs.opacity;
  el.style.animation = "none";
  el.style.transform = tf;
  requestAnimationFrame(() => {
    el.classList.add("is-clearing");
  });
  setTimeout(() => {
    el.remove();
    if (wifzyFxLayer && wifzyFxLayer.children.length === 0) {
      wifzyFxLayer.remove();
      wifzyFxLayer = null;
    }
  }, 260);
}

function letWifzyParticleFallOut(el, { durationMs = 1100, dx = 0, easing = "cubic-bezier(0.35, 0, 0.85, 0.6)", fade = false } = {}) {
  if (!el || el.dataset.clearing === "1") return;
  const r = el.getBoundingClientRect();
  if (r.bottom < 0 || r.top > window.innerHeight + 40) {
    el.remove();
    if (wifzyFxLayer && wifzyFxLayer.children.length === 0) {
      wifzyFxLayer.remove();
      wifzyFxLayer = null;
    }
    return;
  }
  el.dataset.clearing = "1";
  const cs = getComputedStyle(el);
  const tf = cs.transform && cs.transform !== "none" ? cs.transform : "translate(-50%, 0)";
  const dist = Math.max(200, Math.round(window.innerHeight - r.top + 96));
  el.style.opacity = cs.opacity;
  el.style.animation = "none";
  el.style.setProperty("--frozen-tf", tf);
  el.style.setProperty("--clear-dx", `${Math.round(dx)}px`);
  el.style.setProperty("--clear-dist", `${dist}px`);
  el.style.setProperty("--clear-dur", `${(durationMs / 1000).toFixed(2)}s`);
  el.style.setProperty("--clear-ease", easing);
  el.style.transform = `translate(0px, 0px) ${tf}`;
  void el.offsetWidth;
  requestAnimationFrame(() => {
    el.classList.add(fade ? "is-falling-out-fade" : "is-falling-out");
  });
  setTimeout(() => {
    el.remove();
    if (wifzyFxLayer && wifzyFxLayer.children.length === 0) {
      wifzyFxLayer.remove();
      wifzyFxLayer = null;
    }
  }, durationMs + 60);
}

function clearAllWifzyFx({ keepStuck = false } = {}) {
  cancelWifzyBubbleSpawners();
  cancelWifzyRainSpawners();
  cancelWifzyFlowerSpawners();
  if (wifzyGravityActive) {
    restoreWifzyGravity();
  }
  if (!keepStuck) {
    resetWifzyScore();
  } else {
    wifzyScoreEnabled.bubbles = false;
    if (!wifzyFxLayer?.querySelector(".wifzy-glass-drop:not([data-clearing='1'])")) {
      wifzyScoreEnabled.drops = false;
    }
    if (!wifzyFxLayer?.querySelector(".wifzy-flower-stuck:not([data-clearing='1'])")) {
      wifzyScoreEnabled.flowers = false;
    }
    syncWifzyScoreDock();
  }
  if (!wifzyFxLayer) return;
  const items = Array.from(
    wifzyFxLayer.querySelectorAll(".wifzy-fx-item:not([data-clearing='1']):not([data-queued-clear='1'])")
  );
  const bubbles = [];
  items.forEach((el) => {
    if (el.classList.contains("wifzy-rain-drop")) {
      // Let already-falling streaks finish falling naturally along their shower angle
      return;
    }
    if (keepStuck && (el.classList.contains("wifzy-glass-drop") || el.classList.contains("wifzy-flower-stuck"))) {
      // /clear stops active effects while leaving stuck droplets & collected flowers on screen
      return;
    }
    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight + 40) {
      el.remove();
      return;
    }
    if (el.classList.contains("wifzy-float-bubble")) {
      bubbles.push(el);
    } else if (el.classList.contains("wifzy-flower-bit") || el.classList.contains("wifzy-flower-stuck")) {
      const drift = (Math.random() - 0.5) * 90;
      const dur = 850 + Math.round(Math.random() * 650);
      letWifzyParticleFallOut(el, { durationMs: dur, dx: drift });
    } else if (el.classList.contains("wifzy-glass-drop")) {
      el.dataset.clearing = "1";
      const size = Number(el.dataset.size || 12);
      const speedFactor = size >= 17 ? 0.78 : size >= 12 ? 1.0 : 1.32;
      const dur = Math.round((850 + Math.random() * 520) * speedFactor);
      const dist = Math.max(200, Math.round(window.innerHeight - r.top + 110));
      const dx = Math.round((Math.random() - 0.5) * 14);
      el.style.animation = "none";
      el.style.opacity = getComputedStyle(el).opacity;
      el.style.setProperty("--clear-dx", `${dx}px`);
      el.style.setProperty("--clear-dist", `${dist}px`);
      el.style.setProperty("--clear-dur", `${(dur / 1000).toFixed(2)}s`);
      el.style.transform = "translate(-50%, -50%) translate(0px, 0px) scaleX(1) scaleY(1)";
      void el.offsetWidth;
      requestAnimationFrame(() => {
        el.classList.add("is-glass-sliding");
      });
      setTimeout(() => {
        el.remove();
        if (wifzyFxLayer && wifzyFxLayer.children.length === 0) {
          wifzyFxLayer.remove();
          wifzyFxLayer = null;
        }
      }, dur + 80);
    } else {
      clearWifzyFxParticle(el);
    }
  });
  // Shuffle bubbles and pop them in a playful staggered cascade instead of all at once
  for (let i = bubbles.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [bubbles[i], bubbles[j]] = [bubbles[j], bubbles[i]];
  }
  const stepMs = bubbles.length > 0 ? Math.min(48, Math.max(12, Math.floor(720 / bubbles.length))) : 0;
  bubbles.forEach((el, idx) => {
    el.dataset.queuedClear = "1";
    const delay = idx * stepMs;
    if (delay === 0) {
      clearWifzyFxParticle(el);
    } else {
      setTimeout(() => clearWifzyFxParticle(el), delay);
    }
  });
  if (wifzyFxLayer && wifzyFxLayer.children.length === 0) {
    wifzyFxLayer.remove();
    wifzyFxLayer = null;
  }
}

let wifzyHoverRaf = 0;
let wifzyPendingFxHits = [];
const wifzyLastTouchPts = new Map();

function queueWifzyFxPoint(x, y, pad = 16) {
  if (!IS_WIFZY || !wifzyFxLayer || wifzyFxLayer.children.length === 0) return;
  wifzyPendingFxHits.push({ x, y, pad });
  if (wifzyHoverRaf) return;
  wifzyHoverRaf = requestAnimationFrame(() => {
    wifzyHoverRaf = 0;
    const pts = wifzyPendingFxHits;
    wifzyPendingFxHits = [];
    if (!pts.length || !wifzyFxLayer) return;
    const items = wifzyFxLayer.querySelectorAll(
      ".wifzy-fx-item:not([data-clearing='1']):not(.wifzy-rain-drop):not(.wifzy-micro-drop)"
    );
    if (!items.length) return;
    items.forEach((el) => {
      const r = el.getBoundingClientRect();
      for (let i = 0; i < pts.length; i += 1) {
        const pt = pts[i];
        const padPx = pt.pad;
        if (
          pt.x >= r.left - padPx &&
          pt.x <= r.right + padPx &&
          pt.y >= r.top - padPx &&
          pt.y <= r.bottom + padPx
        ) {
          if (el.classList.contains("wifzy-glass-drop")) {
            popWifzyGlassDrop(el, { fromHover: true });
          } else {
            clearWifzyFxParticle(el, { fromHover: true });
          }
          break;
        }
      }
    });
  });
}

function queueWifzyFxSegment(x0, y0, x1, y1, pad) {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  if (dist > 28) {
    const steps = Math.min(8, Math.ceil(dist / 22));
    for (let i = 1; i < steps; i += 1) {
      const t = i / steps;
      queueWifzyFxPoint(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, pad);
    }
  }
  queueWifzyFxPoint(x1, y1, pad);
}

document.addEventListener(
  "pointermove",
  (e) => {
    const isTouch = e.pointerType === "touch";
    const pad = isTouch ? 26 : 16;
    queueWifzyFxPoint(e.clientX, e.clientY, pad);
  },
  { passive: true }
);

document.addEventListener(
  "pointerdown",
  (e) => {
    const pad = e.pointerType === "touch" ? 28 : 16;
    queueWifzyFxPoint(e.clientX, e.clientY, pad);
  },
  { passive: true }
);

document.addEventListener(
  "touchstart",
  (e) => {
    if (!IS_WIFZY || !wifzyFxLayer || wifzyFxLayer.children.length === 0) return;
    for (let i = 0; i < e.changedTouches.length; i += 1) {
      const t = e.changedTouches[i];
      wifzyLastTouchPts.set(t.identifier, { x: t.clientX, y: t.clientY });
      queueWifzyFxPoint(t.clientX, t.clientY, 28);
    }
  },
  { passive: true }
);

document.addEventListener(
  "touchmove",
  (e) => {
    if (!IS_WIFZY || !wifzyFxLayer || wifzyFxLayer.children.length === 0) return;
    for (let i = 0; i < e.touches.length; i += 1) {
      const t = e.touches[i];
      const prev = wifzyLastTouchPts.get(t.identifier);
      if (prev) {
        queueWifzyFxSegment(prev.x, prev.y, t.clientX, t.clientY, 26);
      } else {
        queueWifzyFxPoint(t.clientX, t.clientY, 26);
      }
      wifzyLastTouchPts.set(t.identifier, { x: t.clientX, y: t.clientY });
    }
  },
  { passive: true }
);

document.addEventListener(
  "touchend",
  (e) => {
    for (let i = 0; i < e.changedTouches.length; i += 1) {
      wifzyLastTouchPts.delete(e.changedTouches[i].identifier);
    }
  },
  { passive: true }
);

document.addEventListener(
  "touchcancel",
  (e) => {
    for (let i = 0; i < e.changedTouches.length; i += 1) {
      wifzyLastTouchPts.delete(e.changedTouches[i].identifier);
    }
  },
  { passive: true }
);

const WIFZY_MAX_BUBBLES = 50;
const wifzyBubbleIntervals = new Set();
const wifzyBubbleTimers = new Set();
const WIFZY_BUBBLE_PAIRS = [
  ["#5eead4", "#f472b6"],
  ["#7dd3fc", "#e879f9"],
  ["#a5f3fc", "#fde047"],
  ["#f9a8d4", "#67e8f9"],
  ["#c4b5fd", "#6ee7b7"],
  ["#93c5fd", "#fb7185"],
  ["#fde68a", "#a78bfa"],
];
let wifzyBubbleColorIdx = 0;

function cancelWifzyBubbleSpawners() {
  wifzyBubbleTimers.forEach((id) => clearTimeout(id));
  wifzyBubbleTimers.clear();
  wifzyBubbleIntervals.forEach((id) => clearInterval(id));
  wifzyBubbleIntervals.clear();
}

function spawnWifzyBubble(layer, delayMs = 0) {
  const existing = layer.querySelectorAll(".wifzy-float-bubble:not([data-clearing='1'])");
  if (existing.length >= WIFZY_MAX_BUBBLES) return;
  const b = document.createElement("span");
  b.className = "wifzy-float-bubble wifzy-fx-item";
  const [c1, c2] = WIFZY_BUBBLE_PAIRS[wifzyBubbleColorIdx % WIFZY_BUBBLE_PAIRS.length];
  wifzyBubbleColorIdx += 1;
  const size = 22 + Math.round(Math.random() * 34);
  const durMs = 5600 + Math.round(Math.random() * 4000);
  b.style.setProperty("--fx", `${4 + Math.round(Math.random() * 92)}%`);
  b.style.setProperty("--fs", `${size}px`);
  b.style.setProperty("--fc", c1);
  b.style.setProperty("--fc2", c2);
  b.style.setProperty("--fdx", `${(wifzyBubbleColorIdx % 2 === 0 ? 1 : -1) * (18 + Math.round(Math.random() * 34))}px`);
  b.style.setProperty("--fd", `${(durMs / 1000).toFixed(2)}s`);
  b.style.setProperty("--fdelay", `${(delayMs / 1000).toFixed(2)}s`);
  layer.appendChild(b);
  setTimeout(() => {
    b.remove();
    if (wifzyFxLayer && wifzyFxLayer.children.length === 0) {
      wifzyFxLayer.remove();
      wifzyFxLayer = null;
    }
  }, delayMs + durMs + 160);
}

function launchWifzyFloatBubbles() {
  if (!IS_WIFZY) return;
  cancelWifzyBubbleSpawners();
  showWifzyScorePill("bubbles");
  const layer = getWifzyFxLayer();
  // Immediate starter cascade pouring smoothly from top
  for (let i = 0; i < 18; i += 1) {
    spawnWifzyBubble(layer, Math.round(Math.random() * 2400));
  }
  // Keep spawning continuously until /clear or /clean
  const iv = setInterval(() => {
    if (!IS_WIFZY) {
      clearInterval(iv);
      wifzyBubbleIntervals.delete(iv);
      return;
    }
    spawnWifzyBubble(getWifzyFxLayer(), 0);
  }, 480);
  wifzyBubbleIntervals.add(iv);
}

const WIFZY_MAX_GLASS_DROPS = 110;
const wifzyRainTimers = new Set();
const wifzyRainIntervals = new Set();
let wifzyLastRainAngle = null;
let wifzyLiquidLensReady = false;

function ensureWifzyLiquidGlassFilter() {
  if (wifzyLiquidLensReady || document.getElementById("wifzyDropLens")) return;
  wifzyLiquidLensReady = true;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const c = size / 2;
  const rad = size / 2 - 2;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = (x - c) / rad;
      const dy = (y - c) / rad;
      const r = Math.hypot(dx, dy);
      const idx = (y * size + x) * 4;
      let rv = 128;
      let gv = 128;
      if (r > 0.36 && r < 1.0) {
        // Convex liquid-glass edge refraction: clear center, bent curved perimeter
        const t = Math.min(1, (r - 0.36) / 0.6);
        const edgeFade = r > 0.94 ? (1.0 - r) / 0.06 : 1;
        const mag = Math.pow(Math.sin(t * Math.PI * 0.5), 2.0) * edgeFade;
        rv = Math.max(0, Math.min(255, Math.round(128 - (dx / r) * mag * 124)));
        gv = Math.max(0, Math.min(255, Math.round(128 - (dy / r) * mag * 124)));
      }
      d[idx] = rv;
      d[idx + 1] = gv;
      d[idx + 2] = 128;
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const mapUrl = canvas.toDataURL("image/png");

  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "position:fixed;width:0;height:0;pointer-events:none;overflow:hidden";
  const defs = document.createElementNS(ns, "defs");
  const filter = document.createElementNS(ns, "filter");
  filter.setAttribute("id", "wifzyDropLens");
  filter.setAttribute("x", "0");
  filter.setAttribute("y", "0");
  filter.setAttribute("width", "1");
  filter.setAttribute("height", "1");
  filter.setAttribute("filterUnits", "objectBoundingBox");
  filter.setAttribute("primitiveUnits", "userSpaceOnUse");
  filter.setAttribute("color-interpolation-filters", "sRGB");
  const feImg = document.createElementNS(ns, "feImage");
  feImg.setAttribute("href", mapUrl);
  feImg.setAttribute("x", "0%");
  feImg.setAttribute("y", "0%");
  feImg.setAttribute("width", "100%");
  feImg.setAttribute("height", "100%");
  feImg.setAttribute("preserveAspectRatio", "none");
  feImg.setAttribute("result", "lensMap");
  const disp = document.createElementNS(ns, "feDisplacementMap");
  disp.setAttribute("in", "SourceGraphic");
  disp.setAttribute("in2", "lensMap");
  disp.setAttribute("scale", "10");
  disp.setAttribute("xChannelSelector", "R");
  disp.setAttribute("yChannelSelector", "G");
  filter.appendChild(feImg);
  filter.appendChild(disp);
  defs.appendChild(filter);
  svg.appendChild(defs);
  document.body.appendChild(svg);
}

function popWifzyGlassDrop(el, { fromHover = false } = {}) {
  if (!el || el.dataset.clearing === "1") return;
  el.dataset.clearing = "1";
  if (fromHover) {
    bumpWifzyScore("drops");
  }
  const r = el.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const size = Number(el.dataset.size || Math.max(r.width, r.height) || 12);
  const parent = el.parentElement || getWifzyFxLayer();

  el.style.animation = "none";
  el.classList.add("is-popping");
  setTimeout(() => {
    el.remove();
    if (wifzyFxLayer && wifzyFxLayer.children.length === 0) {
      wifzyFxLayer.remove();
      wifzyFxLayer = null;
    }
  }, 150);

  const count = size >= 18 ? 6 : size >= 11 ? 4 : 2;
  for (let i = 0; i < count; i += 1) {
    const mini = document.createElement("span");
    mini.className = "wifzy-micro-drop";
    mini.dataset.clearing = "1";
    const ms = 2.6 + Math.random() * 3.0;
    const spreadX = (Math.random() - 0.5) * (size * 1.4 + 28);
    const kickY = -(5 + Math.random() * 14);
    const fallY = Math.max(140, Math.round(window.innerHeight - cy + 60));
    const durMs = 680 + Math.round(Math.random() * 520);
    mini.style.left = `${(cx + (Math.random() - 0.5) * r.width * 0.5).toFixed(1)}px`;
    mini.style.top = `${(cy + (Math.random() - 0.5) * r.height * 0.4).toFixed(1)}px`;
    mini.style.setProperty("--ms", `${ms.toFixed(1)}px`);
    mini.style.setProperty("--mh", `${(ms * (1.18 + Math.random() * 0.25)).toFixed(1)}px`);
    mini.style.setProperty("--mx", `${spreadX.toFixed(1)}px`);
    mini.style.setProperty("--my-peak", `${kickY.toFixed(1)}px`);
    mini.style.setProperty("--fall-y", `${fallY}px`);
    mini.style.setProperty("--md", `${(durMs / 1000).toFixed(2)}s`);
    parent.appendChild(mini);
    setTimeout(() => {
      mini.remove();
      if (wifzyFxLayer && wifzyFxLayer.children.length === 0) {
        wifzyFxLayer.remove();
        wifzyFxLayer = null;
      }
    }, durMs + 60);
  }
}

function cancelWifzyRainSpawners() {
  wifzyRainTimers.forEach((id) => clearTimeout(id));
  wifzyRainTimers.clear();
  wifzyRainIntervals.forEach((id) => clearInterval(id));
  wifzyRainIntervals.clear();
}

function spawnWifzyRainStreak(layer, angleDeg, travelX, distY, minX, maxX, delayMs = 0) {
  const drop = document.createElement("span");
  drop.className = "wifzy-rain-drop wifzy-fx-item";
  const durMs = 900 + Math.round(Math.random() * 520);
  const rx = Math.round(minX + Math.random() * (maxX - minX));
  drop.style.left = `${rx}px`;
  drop.style.setProperty("--rw", `${(1.5 + Math.random() * 1.4).toFixed(1)}px`);
  drop.style.setProperty("--rh", `${42 + Math.round(Math.random() * 52)}px`);
  drop.style.setProperty("--rain-angle", `${angleDeg}deg`);
  drop.style.setProperty("--rain-dx", `${travelX}px`);
  drop.style.setProperty("--rain-dy", `${distY}px`);
  drop.style.setProperty("--rd", `${(durMs / 1000).toFixed(2)}s`);
  drop.style.setProperty("--rdelay", `${(delayMs / 1000).toFixed(2)}s`);
  layer.appendChild(drop);
  setTimeout(() => {
    drop.remove();
    if (wifzyFxLayer && wifzyFxLayer.children.length === 0) {
      wifzyFxLayer.remove();
      wifzyFxLayer = null;
    }
  }, delayMs + durMs + 140);
}

function spawnWifzyGlassDrop(layer) {
  const existing = layer.querySelectorAll(".wifzy-glass-drop");
  if (existing.length >= WIFZY_MAX_GLASS_DROPS) {
    existing[0]?.remove();
  }
  const drop = document.createElement("span");
  const roll = Math.random();
  let shape = "shape-bead";
  let width = 5 + Math.round(Math.random() * 3);
  let height = Math.round(width * (1.06 + Math.random() * 0.2));
  if (roll > 0.88) {
    // Plump wide dome hero drop with strong curved-edge light bending
    shape = "shape-dome";
    width = 20 + Math.round(Math.random() * 10);
    height = Math.round(width * (0.84 + Math.random() * 0.14));
  } else if (roll > 0.62) {
    // Asymmetric medium liquid-glass droplet
    shape = "shape-bean";
    width = 11 + Math.round(Math.random() * 6);
    height = Math.round(width * (1.1 + Math.random() * 0.22));
  } else if (roll > 0.36) {
    // Slender vertical clinging droplet
    shape = "shape-oval";
    width = 8 + Math.round(Math.random() * 4);
    height = Math.round(width * (1.32 + Math.random() * 0.28));
  }
  drop.className = `wifzy-glass-drop ${shape} wifzy-fx-item`;
  drop.dataset.size = String(Math.max(width, height));
  drop.style.setProperty("--gx", `${(2 + Math.random() * 96).toFixed(1)}%`);
  drop.style.setProperty("--gy", `${(3 + Math.random() * 92).toFixed(1)}%`);
  drop.style.setProperty("--gw", `${width}px`);
  drop.style.setProperty("--gh", `${height}px`);
  layer.appendChild(drop);
}

function launchWifzyRain() {
  if (!IS_WIFZY) return;
  cancelWifzyRainSpawners();
  ensureWifzyLiquidGlassFilter();
  showWifzyScorePill("drops");
  const layer = getWifzyFxLayer();
  let angleDeg = Math.round((Math.random() - 0.5) * 44);
  if (wifzyLastRainAngle !== null && Math.abs(angleDeg - wifzyLastRainAngle) < 8) {
    angleDeg = angleDeg >= 0 ? -Math.max(8, Math.round(8 + Math.random() * 14)) : Math.max(8, Math.round(8 + Math.random() * 14));
  }
  wifzyLastRainAngle = angleDeg;

  const distY = Math.round(window.innerHeight * 1.2 + 110);
  const travelX = Math.round(-Math.tan((angleDeg * Math.PI) / 180) * distY);
  const minX = Math.min(0, -travelX) - 24;
  const maxX = Math.max(window.innerWidth, window.innerWidth - travelX) + 24;

  // Immediate starter wave pouring cleanly from above the top edge
  for (let i = 0; i < 8; i += 1) {
    spawnWifzyRainStreak(layer, angleDeg, travelX, distY, minX, maxX, Math.round(Math.random() * 180));
  }

  // Continuous rain until /clear
  const streakInterval = setInterval(() => {
    if (!IS_WIFZY) {
      clearInterval(streakInterval);
      wifzyRainIntervals.delete(streakInterval);
      return;
    }
    const activeLayer = getWifzyFxLayer();
    for (let i = 0; i < 4; i += 1) {
      spawnWifzyRainStreak(activeLayer, angleDeg, travelX, distY, minX, maxX, Math.round(Math.random() * 90));
    }
  }, 115);
  wifzyRainIntervals.add(streakInterval);

  // Initial cluster of sticky droplets landing shortly after the rain reaches the glass
  for (let i = 0; i < 16; i += 1) {
    const delay = 220 + Math.round(Math.random() * 1800);
    const tid = setTimeout(() => {
      wifzyRainTimers.delete(tid);
      if (!IS_WIFZY) return;
      spawnWifzyGlassDrop(getWifzyFxLayer());
    }, delay);
    wifzyRainTimers.add(tid);
  }

  // Keep adding fresh sticky glass droplets continuously (capped cleanly at 110) until /clear
  const dropInterval = setInterval(() => {
    if (!IS_WIFZY) {
      clearInterval(dropInterval);
      wifzyRainIntervals.delete(dropInterval);
      return;
    }
    spawnWifzyGlassDrop(getWifzyFxLayer());
  }, 300);
  wifzyRainIntervals.add(dropInterval);
}

function createThemeFlowerSvg() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 32 32");
  svg.setAttribute("aria-hidden", "true");
  for (let p = 0; p < 5; p += 1) {
    const petal = document.createElementNS(ns, "ellipse");
    petal.setAttribute("cx", "16");
    petal.setAttribute("cy", "8.2");
    petal.setAttribute("rx", "4.4");
    petal.setAttribute("ry", "6.6");
    petal.setAttribute("fill", "currentColor");
    petal.setAttribute("transform", `rotate(${p * 72} 16 16)`);
    svg.appendChild(petal);
  }
  const core = document.createElementNS(ns, "circle");
  core.setAttribute("cx", "16");
  core.setAttribute("cy", "16");
  core.setAttribute("r", "3.4");
  core.setAttribute("fill", "#fff9e6");
  core.setAttribute("fill-opacity", "0.92");
  svg.appendChild(core);
  return svg;
}

const WIFZY_MAX_STUCK_FLOWERS = 56;
const wifzyFlowerTimers = new Set();

function cancelWifzyFlowerSpawners() {
  wifzyFlowerTimers.forEach((id) => clearTimeout(id));
  wifzyFlowerTimers.clear();
}

function spawnWifzyStuckFlower(layer, isDeep = false) {
  const existing = layer.querySelectorAll(".wifzy-flower-stuck");
  if (existing.length >= WIFZY_MAX_STUCK_FLOWERS) {
    existing[0]?.remove();
  }
  const bit = document.createElement("span");
  bit.className = `wifzy-flower-stuck wifzy-fx-item${isDeep ? " is-deep" : ""}`;
  const size = 18 + Math.round(Math.random() * 20);
  const clusterBottom = Math.random() < 0.56;
  const topPct = clusterBottom
    ? 78 + Math.random() * 17
    : 8 + Math.random() * 68;
  bit.style.setProperty("--flx", `${(3 + Math.random() * 94).toFixed(1)}%`);
  bit.style.setProperty("--fly", `${topPct.toFixed(1)}%`);
  bit.style.setProperty("--fls", `${size}px`);
  bit.style.setProperty("--flrot", `${Math.round((Math.random() - 0.5) * 320)}deg`);
  bit.appendChild(createThemeFlowerSvg());
  layer.appendChild(bit);
}

function launchWifzyFlowers() {
  if (!IS_WIFZY) return;
  showWifzyScorePill("flowers");
  const layer = getWifzyFxLayer();
  for (let i = 0; i < 70; i += 1) {
    const bit = document.createElement("span");
    bit.className = `wifzy-flower-bit wifzy-fx-item${i % 2 === 0 ? " is-deep" : ""}`;
    const size = 16 + Math.round(Math.random() * 22);
    const dir = i % 2 === 0 ? 1 : -1;
    bit.style.setProperty("--flx", `${2 + Math.round(Math.random() * 96)}%`);
    bit.style.setProperty("--fls", `${size}px`);
    bit.style.setProperty("--flsway", `${dir * (20 + Math.round(Math.random() * 40))}px`);
    bit.style.setProperty("--flrot0", `${Math.round((Math.random() - 0.5) * 60)}deg`);
    bit.style.setProperty("--flrot1", `${dir * (110 + Math.round(Math.random() * 90))}deg`);
    bit.style.setProperty("--flrot2", `${dir * (220 + Math.round(Math.random() * 140))}deg`);
    bit.style.setProperty("--fld", `${(5.2 + Math.random() * 3.8).toFixed(2)}s`);
    bit.style.setProperty("--fldelay", `${(Math.random() * 4.5).toFixed(2)}s`);
    bit.appendChild(createThemeFlowerSvg());
    layer.appendChild(bit);
  }
  // Also let a bunch of blossoms gradually land and collect on the screen
  for (let i = 0; i < 20; i += 1) {
    const delay = 1100 + Math.round(Math.random() * 4200);
    const tid = setTimeout(() => {
      wifzyFlowerTimers.delete(tid);
      if (!IS_WIFZY) return;
      spawnWifzyStuckFlower(getWifzyFxLayer(), i % 2 === 0);
    }, delay);
    wifzyFlowerTimers.add(tid);
  }
  trimWifzyFxOverflow(layer);
}

let wifzyGravityActive = false;
let wifzyGravityStageEl = null;
let wifzyGravityRoomKey = null;
let wifzyGravityCleanupTimer = null;
let wifzyGravityNextZ = 10;
const wifzyGravityBodiesByEl = new Map();
const wifzyGravityBodiesById = new Map();
let wifzyGravityRaf = 0;
let wifzyGravityLastT = 0;
let wifzyGravityDragState = null;
let wifzyGravX = 0;
let wifzyGravY = 1850;
let wifzyBounceCombo = 0;
let wifzyBounceComboTimer = null;
let wifzyBounceCleanupTimer = null;
let wifzyTiltBound = false;

function getWifzyGravityBounds() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const topBar = document.querySelector(".top-bar");
  const bottomDock = document.querySelector(".bottom-dock");
  const topRect = topBar?.getBoundingClientRect();
  const botRect = bottomDock?.getBoundingClientRect();
  const left = 6;
  const right = Math.max(left + 120, vw - 6);
  const top = Math.max(6, Math.round((topRect?.bottom || 58) + 6));
  const bottom = Math.max(top + 140, Math.round((botRect?.top || vh - 76) - 8));
  const screenBottom = Math.max(bottom, vh - 6);
  const dockLeft = Math.round(botRect?.left ?? left);
  const dockRight = Math.round(botRect?.right ?? right);
  return { left, right, top, bottom, screenBottom, dockLeft, dockRight, width: right - left, height: bottom - top };
}

function isWifzyBodyInSidePocket(b, bounds) {
  const hasLeftPocket = bounds.dockLeft - bounds.left >= 120;
  const hasRightPocket = bounds.right - bounds.dockRight >= 120;
  const cx = b.x + b.w * 0.5;
  return (hasLeftPocket && cx < bounds.dockLeft + 24) || (hasRightPocket && cx > bounds.dockRight - 24);
}

function getWifzyGravityFloor(b, bounds, includeLift = true) {
  const shelfY = isWifzyBodyInSidePocket(b, bounds) ? bounds.screenBottom : bounds.bottom;
  const lift = includeLift ? (b.stackLift || 0) : 0;
  return Math.max(bounds.top, shelfY - b.h - lift);
}

function getWifzyGravityStage() {
  if (!wifzyGravityStageEl || !wifzyGravityStageEl.isConnected) {
    wifzyGravityStageEl = document.createElement("div");
    wifzyGravityStageEl.id = "wifzyGravityStage";
    wifzyGravityStageEl.className = "wifzy-gravity-stage";
    document.body.appendChild(wifzyGravityStageEl);
  }
  return wifzyGravityStageEl;
}

function handleWifzyDeviceTilt(e) {
  if (!IS_WIFZY || !wifzyGravityActive) return;
  if (typeof e.gamma !== "number" || typeof e.beta !== "number") return;
  const gammaRad = Math.max(-50, Math.min(50, e.gamma)) * (Math.PI / 180);
  const targetGx = Math.sin(gammaRad) * 900;
  const targetGy = Math.max(820, Math.cos(gammaRad) * 1850);
  const nextGx = wifzyGravX + (targetGx - wifzyGravX) * 0.25;
  const nextGy = wifzyGravY + (targetGy - wifzyGravY) * 0.25;
  const woke = Math.abs(targetGx - wifzyGravX) > 210;
  wifzyGravX = nextGx;
  wifzyGravY = nextGy;
  if (woke) wakeAllWifzyGravityBodies();
}

function setWifzyTiltActive() {
  // Keep gravity strictly vertical so resting piles never wake or drift on hand tremor
}

function spawnWifzyGravityDust(vpX, vpY, count = 4, power = 1) {
  if (!IS_WIFZY || !wifzyGravityActive || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const stage = getWifzyGravityStage();
  if (stage.querySelectorAll(".wifzy-gravity-dust").length >= 24) return;
  for (let i = 0; i < count; i += 1) {
    const p = document.createElement("span");
    p.className = "wifzy-gravity-dust";
    const size = 3 + Math.random() * 4 * Math.min(1.3, power);
    const dx = (Math.random() - 0.5) * (36 + 44 * power);
    const dy = -(6 + Math.random() * (22 + 22 * power));
    p.style.left = `${vpX.toFixed(1)}px`;
    p.style.top = `${vpY.toFixed(1)}px`;
    p.style.setProperty("--ds", `${size.toFixed(1)}px`);
    p.style.setProperty("--ddx", `${dx.toFixed(1)}px`);
    p.style.setProperty("--ddy", `${dy.toFixed(1)}px`);
    stage.appendChild(p);
    setTimeout(() => p.remove(), 380);
  }
}

function getWifzyGravityRoomKey() {
  if (state.dmPeer) return `dm:${state.dmPeer}`;
  return `${state.mode}:${state.roomCode || "public"}`;
}

function computeWifzyGravityMass(w, h) {
  const area = Math.max(4000, w * h);
  return Math.max(0.75, Math.min(2.6, Math.sqrt(area / 19000)));
}

function applyWifzyProxyTransform(body) {
  const sq =
    Math.abs(body.sx - 1) > 0.004 || Math.abs(body.sy - 1) > 0.004
      ? ` scale(${body.sx.toFixed(3)}, ${body.sy.toFixed(3)})`
      : "";
  body.el.style.transform = `translate3d(${body.x.toFixed(1)}px, ${body.y.toFixed(1)}px, 0) rotate(${body.gr.toFixed(1)}deg)${sq}`;
}

function stopWifzyGravityLoop() {
  if (wifzyGravityRaf) {
    cancelAnimationFrame(wifzyGravityRaf);
    wifzyGravityRaf = 0;
  }
}

function ensureWifzyGravityLoop() {
  if (wifzyGravityRaf || !wifzyGravityActive || wifzyGravityBodiesByEl.size === 0) return;
  wifzyGravityLastT = performance.now();
  wifzyGravityRaf = requestAnimationFrame(stepWifzyGravityWorld);
}

function wakeAllWifzyGravityBodies() {
  wifzyGravityBodiesByEl.forEach((b) => {
    b.sleeping = false;
    b.sleepFrames = 0;
  });
  ensureWifzyGravityLoop();
}

function spawnWifzyGravityProxy(sourceRow, { vx = 0, vy = 40, vr = 0 } = {}) {
  const rect = sourceRow.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const cardEl = sourceRow.querySelector(".msg-bubble, .msg-file-card, .msg-image-card, .msg-tombstone");
  const cardRect = cardEl?.getBoundingClientRect() || rect;
  const padL = Math.max(0, cardRect.left - rect.left);
  const padT = Math.max(0, cardRect.top - rect.top);
  const cw = Math.max(24, cardRect.width || rect.width);
  const ch = Math.max(20, cardRect.height || rect.height);
  const stage = getWifzyGravityStage();
  const clone = sourceRow.cloneNode(true);
  clone.removeAttribute("id");
  clone.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
  clone.querySelectorAll("video").forEach((v) => v.pause?.());
  clone.classList.remove("wifzy-bounce-active", "wifzy-gravity-ghost", "wifzy-gravity-returning");
  clone.classList.add("wifzy-gravity-proxy");
  clone.style.animation = "none";
  clone.style.opacity = "";
  clone.style.transition = "";
  clone.style.width = `${rect.width.toFixed(1)}px`;
  clone.style.height = `${rect.height.toFixed(1)}px`;
  clone.style.maxWidth = "none";
  clone.style.zIndex = String((wifzyGravityNextZ += 1));

  sourceRow.classList.add("wifzy-gravity-ghost");
  stage.appendChild(clone);

  const mass = computeWifzyGravityMass(cw, ch);
  const restitution = Math.max(0.32, Math.min(0.48, 0.48 - (mass - 0.75) * 0.08));
  const body = {
    el: clone,
    sourceRow,
    msgId: sourceRow.dataset.msgId || null,
    x: rect.left,
    y: rect.top,
    w: rect.width,
    h: rect.height,
    padL,
    padT,
    cw,
    ch,
    gr: 0,
    vx,
    vy,
    vr,
    sx: 1,
    sy: 1,
    mass,
    restitution,
    supported: false,
    sleeping: false,
    sleepFrames: 0,
    dragging: false,
    airborne: false,
    lastDustT: 0,
  };
  wifzyGravityBodiesByEl.set(clone, body);
  if (body.msgId) wifzyGravityBodiesById.set(body.msgId, body);
  applyWifzyProxyTransform(body);
  return body;
}

function destroyWifzyGravityImmediate() {
  stopWifzyGravityLoop();
  setWifzyTiltActive(false);
  if (wifzyGravityCleanupTimer) {
    clearTimeout(wifzyGravityCleanupTimer);
    wifzyGravityCleanupTimer = null;
  }
  if (wifzyGravityDragState) {
    wifzyGravityDragState = null;
  }
  wifzyGravityActive = false;
  wifzyGravityRoomKey = null;
  wifzyGravityBodiesByEl.clear();
  wifzyGravityBodiesById.clear();
  if (wifzyGravityStageEl) {
    wifzyGravityStageEl.remove();
    wifzyGravityStageEl = null;
  }
  els.chatFeed?.querySelectorAll(".wifzy-gravity-ghost").forEach((el) => {
    el.classList.remove("wifzy-gravity-ghost");
  });
}

function saveWifzyGravityStateBeforeRender() {
  if (!IS_WIFZY || !wifzyGravityActive) return;
  if (getWifzyGravityRoomKey() !== wifzyGravityRoomKey) {
    destroyWifzyGravityImmediate();
  }
}

function reapplyWifzyGravityAfterRender() {
  if (!IS_WIFZY || !wifzyGravityActive || !els.chatFeed) return;
  if (getWifzyGravityRoomKey() !== wifzyGravityRoomKey) {
    destroyWifzyGravityImmediate();
    return;
  }
  const rows = Array.from(els.chatFeed.querySelectorAll(".msg-row[data-msg-id]"));
  const seenIds = new Set();
  const bounds = getWifzyGravityBounds();
  let spawned = false;

  rows.forEach((row) => {
    const msgId = row.dataset.msgId;
    if (!msgId) return;
    seenIds.add(msgId);
    const existing = wifzyGravityBodiesById.get(msgId);
    if (existing) {
      row.classList.add("wifzy-gravity-ghost");
      existing.sourceRow = row;
    } else {
      const r = row.getBoundingClientRect();
      if (r.height > 0 && r.bottom > bounds.top - 80 && r.top < bounds.bottom + 80) {
        const vx = row.classList.contains("outgoing")
          ? -(40 + Math.random() * 140)
          : row.classList.contains("incoming")
            ? 40 + Math.random() * 140
            : (Math.random() - 0.5) * 140;
        const vr = (Math.random() < 0.5 ? -1 : 1) * (15 + Math.random() * 30);
        spawnWifzyGravityProxy(row, { vx, vy: 60, vr });
        spawned = true;
      }
    }
  });

  // Drop proxies whose message was unsent/deleted/expired
  wifzyGravityBodiesById.forEach((body, msgId) => {
    if (!seenIds.has(msgId)) {
      body.el.remove();
      wifzyGravityBodiesByEl.delete(body.el);
      wifzyGravityBodiesById.delete(msgId);
    }
  });

  if (spawned) {
    wakeAllWifzyGravityBodies();
  }
}

function stepWifzyGravityWorld(now) {
  wifzyGravityRaf = 0;
  if (!wifzyGravityActive || wifzyGravityBodiesByEl.size === 0) return;
  const dt = Math.min(0.04, Math.max(0.004, (now - wifzyGravityLastT) / 1000));
  wifzyGravityLastT = now;
  const bounds = getWifzyGravityBounds();
  const bodies = Array.from(wifzyGravityBodiesByEl.values());
  let anyAwake = false;

  for (let i = 0; i < bodies.length; i += 1) {
    const b = bodies[i];
    b.sx += (1 - b.sx) * Math.min(1, 14 * dt);
    b.sy += (1 - b.sy) * Math.min(1, 14 * dt);

    if (b.dragging) {
      const st = wifzyGravityDragState;
      if (st && st.body === b) {
        // Decay hand velocity so stopping mid-air lets the heavy side swing & settle naturally
        st.handVx *= Math.pow(0.82, dt * 60);
        const targetGr = -st.grabOffsetX * 78 + Math.max(-44, Math.min(44, -st.handVx * 0.032));
        const torque = (targetGr - b.gr) * 32;
        b.vr = (b.vr + torque * dt) * Math.pow(0.84, dt * 60);
        b.gr += b.vr * dt;

        // Keep the exact pinched edge point glued right under the cursor/finger
        const rad = (b.gr * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const rotOffX = st.localX * cos - st.localY * sin;
        const rotOffY = st.localX * sin + st.localY * cos;
        b.x = st.px - b.w * 0.5 - rotOffX;
        b.y = Math.min(getWifzyGravityFloor(b, bounds, false), st.py - b.h * 0.5 - rotOffY);
      }
      applyWifzyProxyTransform(b);
      anyAwake = true;
      continue;
    }
    if (b.sleeping) {
      applyWifzyProxyTransform(b);
      continue;
    }

    // Classic smooth ballistic gravity from 9418fa6 across the FULL viewport stage
    b.vy += 1750 * dt;
    b.vx *= Math.pow(0.992, dt * 60);
    b.vr *= Math.pow(0.975, dt * 60);

    const prevX = b.x;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.gr += b.vr * dt;

    // Side curbs of the composer bar when a card is down inside a left/right corner pocket
    if (b.y + b.h > bounds.bottom + 8) {
      const prevCx = prevX + b.w * 0.5;
      const curCx = b.x + b.w * 0.5;
      const dockWallL = bounds.dockLeft + 18;
      const dockWallR = bounds.dockRight - 18;
      if (prevCx < dockWallL && curCx >= dockWallL) {
        b.x = dockWallL - b.w * 0.5 - 2;
        b.vx = -Math.abs(b.vx) * 0.56;
        b.vr *= -0.5;
      } else if (prevCx > dockWallR && curCx <= dockWallR) {
        b.x = dockWallR - b.w * 0.5 + 2;
        b.vx = Math.abs(b.vx) * 0.56;
        b.vr *= -0.5;
      }
    }

    const maxX = Math.max(bounds.left, bounds.right - b.w);
    const maxY = getWifzyGravityFloor(b, bounds, true);

    if (b.x < bounds.left) {
      const hitV = Math.abs(b.vx);
      b.x = bounds.left;
      b.vx = hitV * 0.56;
      b.vr *= -0.5;
      if (hitV > 260 && now - b.lastDustT > 95) {
        b.lastDustT = now;
        b.sx = 0.92;
        b.sy = 1.07;
        spawnWifzyGravityDust(bounds.left + 2, b.y + b.h * 0.5, 3, hitV / 800);
      }
    } else if (b.x > maxX) {
      const hitV = Math.abs(b.vx);
      b.x = maxX;
      b.vx = -hitV * 0.56;
      b.vr *= -0.5;
      if (hitV > 260 && now - b.lastDustT > 95) {
        b.lastDustT = now;
        b.sx = 0.92;
        b.sy = 1.07;
        spawnWifzyGravityDust(bounds.right - 2, b.y + b.h * 0.5, 3, hitV / 800);
      }
    }

    if (b.y >= maxY) {
      const hitV = Math.abs(b.vy);
      b.y = maxY;
      if (hitV > 95) {
        b.vy = -hitV * 0.42;
        b.vx *= 0.82;
        b.vr *= 0.65;
        const sq = Math.min(0.11, hitV / 5000);
        b.sx = Math.max(b.sx, 1 + sq);
        b.sy = Math.min(b.sy, 1 - sq);
        if (hitV > 280 && now - b.lastDustT > 95) {
          b.lastDustT = now;
          const dustY = isWifzyBodyInSidePocket(b, bounds) ? bounds.screenBottom - 2 : bounds.bottom - 2;
          spawnWifzyGravityDust(b.x + b.w * 0.5, dustY, 4, hitV / 750);
        }
      } else {
        b.vy = 0;
        b.vx *= 0.78;
        b.vr *= 0.7;
      }
    }

    const speed = Math.hypot(b.vx, b.vy);
    const airborne = b.y < maxY - 18 && speed > 45;
    if (airborne !== b.airborne) {
      b.airborne = airborne;
      b.el.classList.toggle("is-airborne", airborne);
    }

    const settled =
      b.y >= maxY - 0.5 &&
      Math.abs(b.vy) < 18 &&
      Math.abs(b.vx) < 16 &&
      Math.abs(b.vr) < 8 &&
      Math.abs(b.sx - 1) < 0.01 &&
      Math.abs(b.sy - 1) < 0.01;
    if (settled) {
      b.vx = 0;
      b.vy = 0;
      b.vr = 0;
      b.sx = 1;
      b.sy = 1;
      b.sleeping = true;
      b.airborne = false;
      b.el.classList.remove("is-airborne");
    } else {
      anyAwake = true;
    }

    applyWifzyProxyTransform(b);
  }

  if (anyAwake) {
    wifzyGravityRaf = requestAnimationFrame(stepWifzyGravityWorld);
  }
}

function restoreWifzyGravity() {
  if (!wifzyGravityActive && !wifzyGravityStageEl) return;
  stopWifzyGravityLoop();
  setWifzyTiltActive(false);
  if (wifzyGravityCleanupTimer) {
    clearTimeout(wifzyGravityCleanupTimer);
    wifzyGravityCleanupTimer = null;
  }
  if (wifzyGravityDragState) {
    wifzyGravityDragState = null;
  }
  const bodies = Array.from(wifzyGravityBodiesByEl.values());
  wifzyGravityActive = false;
  wifzyGravityRoomKey = null;
  wifzyGravityBodiesByEl.clear();
  wifzyGravityBodiesById.clear();

  if (bodies.length === 0) {
    destroyWifzyGravityImmediate();
    return;
  }

  bodies.forEach((b, idx) => {
    const delay = Math.min(0.22, idx * 0.022);
    const home = b.sourceRow?.isConnected ? b.sourceRow.getBoundingClientRect() : null;
    b.el.classList.remove("is-gravity-dragging", "is-airborne");
    b.el.style.pointerEvents = "none";
    b.el.style.transition = `transform 0.52s cubic-bezier(0.22, 1.24, 0.36, 1) ${delay.toFixed(3)}s, opacity 0.25s ease ${delay.toFixed(3)}s`;
    if (home && home.width > 0 && home.height > 0 && home.bottom > -120 && home.top < window.innerHeight + 120) {
      b.el.style.transform = `translate3d(${home.left.toFixed(1)}px, ${home.top.toFixed(1)}px, 0) rotate(0deg)`;
    } else {
      b.el.style.transform = `translate3d(${b.x.toFixed(1)}px, ${(b.y - 40).toFixed(1)}px, 0) rotate(0deg) scale(0.92)`;
      b.el.style.opacity = "0";
    }
  });

  wifzyGravityCleanupTimer = setTimeout(() => {
    wifzyGravityCleanupTimer = null;
    if (wifzyGravityStageEl) {
      wifzyGravityStageEl.remove();
      wifzyGravityStageEl = null;
    }
    els.chatFeed?.querySelectorAll(".wifzy-gravity-ghost").forEach((el) => {
      el.classList.remove("wifzy-gravity-ghost");
    });
  }, 780);
}

function toggleWifzyGravity(forceRestore = false) {
  if (!IS_WIFZY || !els.chatFeed) return;
  if (forceRestore) {
    restoreWifzyGravity();
    return;
  }
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  if (wifzyGravityCleanupTimer) {
    destroyWifzyGravityImmediate();
  }

  const bounds = getWifzyGravityBounds();
  const rows = Array.from(els.chatFeed.querySelectorAll(".msg-row, .chat-empty-hint")).filter((el) => {
    if (el.classList.contains("wifzy-gravity-ghost")) return false;
    const r = el.getBoundingClientRect();
    return r.height > 0 && r.bottom > bounds.top - 40 && r.top < bounds.bottom + 40;
  });

  if (rows.length === 0) return;

  if (!wifzyGravityActive) {
    wifzyGravityActive = true;
    wifzyGravityRoomKey = getWifzyGravityRoomKey();
    wifzyGravityViewportWidth = window.innerWidth;
    setWifzyTiltActive(true);
  }

  // Classic organic same-side piles with gentle scatter + natural tilt (zero collisions!)
  rows.reverse().forEach((row, i) => {
    const isOutgoing = row.classList.contains("outgoing");
    const isIncoming = row.classList.contains("incoming");
    const sideSpread = Math.min(180, bounds.width * 0.22);
    const vx = isOutgoing
      ? -Math.random() * sideSpread + Math.random() * 26
      : isIncoming
        ? Math.random() * sideSpread - Math.random() * 26
        : (Math.random() - 0.5) * 120;
    const vy = Math.max(0, 60 - i * 16);
    const vr = (i % 2 === 0 ? 1 : -1) * (8 + Math.random() * 16);
    const body = spawnWifzyGravityProxy(row, { vx, vy, vr });
    if (body) {
      body.stackLift = (i % 3) * 10;
    }
  });

  wakeAllWifzyGravityBodies();
}

let wifzyGravityViewportWidth = window.innerWidth;
window.addEventListener("resize", () => {
  const w = window.innerWidth;
  if (wifzyGravityActive && Math.abs(w - wifzyGravityViewportWidth) > 24) {
    wifzyGravityViewportWidth = w;
    restoreWifzyGravity();
  }
});

document.addEventListener("pointerdown", (e) => {
  if (!IS_WIFZY || !wifzyGravityActive || e.button > 0) return;
  const proxy = e.target?.closest?.(".wifzy-gravity-proxy");
  if (!proxy) return;
  const body = wifzyGravityBodiesByEl.get(proxy);
  if (!body) return;
  e.preventDefault();
  proxy.style.zIndex = String((wifzyGravityNextZ += 1));
  const rect = proxy.getBoundingClientRect();
  const cx = rect.left + rect.width * 0.5;
  const cy = rect.top + rect.height * 0.5;
  const dpx = e.clientX - cx;
  const dpy = e.clientY - cy;
  // Un-rotate grab offset into local card coordinates so grabbing a tilted card never jumps
  const rad = (-body.gr * Math.PI) / 180;
  const localX = dpx * Math.cos(rad) - dpy * Math.sin(rad);
  const localY = dpx * Math.sin(rad) + dpy * Math.cos(rad);
  const grabOffsetX = Math.max(-1, Math.min(1, localX / Math.max(40, body.w * 0.5)));
  body.vx = 0;
  body.vy = 0;
  body.vr = 0;
  body.sleeping = false;
  body.dragging = true;
  proxy.classList.remove("is-airborne");
  proxy.classList.add("is-gravity-dragging");
  try {
    proxy.setPointerCapture(e.pointerId);
  } catch {}
  wakeAllWifzyGravityBodies();
  wifzyGravityDragState = {
    body,
    pointerId: e.pointerId,
    px: e.clientX,
    py: e.clientY,
    localX,
    localY,
    grabOffsetX,
    handVx: 0,
    samples: [{ x: e.clientX, y: e.clientY, t: performance.now() }],
  };
  ensureWifzyGravityLoop();
});

document.addEventListener(
  "pointermove",
  (e) => {
    const st = wifzyGravityDragState;
    if (!st || e.pointerId !== st.pointerId) return;
    const now = performance.now();
    st.px = e.clientX;
    st.py = e.clientY;
    st.samples.push({ x: e.clientX, y: e.clientY, t: now });
    while (st.samples.length > 2 && now - st.samples[0].t > 100) {
      st.samples.shift();
    }
    let instVx = 0;
    let instVy = 0;
    if (st.samples.length >= 2) {
      const a = st.samples[st.samples.length - 2];
      const b = st.samples[st.samples.length - 1];
      const dt = Math.max(1, b.t - a.t) / 1000;
      instVx = (b.x - a.x) / dt;
      instVy = (b.y - a.y) / dt;
    }
    st.handVx = Math.max(-1800, Math.min(1800, instVx));
    st.body.vx = st.handVx;
    st.body.vy = Math.max(-1800, Math.min(1800, instVy));
    ensureWifzyGravityLoop();
  },
  { passive: true }
);

function finishWifzyGravityDrag(e) {
  const st = wifzyGravityDragState;
  if (!st || (e && e.pointerId !== st.pointerId)) return;
  wifzyGravityDragState = null;
  const b = st.body;
  b.dragging = false;
  b.el.classList.remove("is-gravity-dragging");
  const now = performance.now();
  while (st.samples.length > 2 && now - st.samples[0].t > 110) {
    st.samples.shift();
  }
  let vx = 0;
  let vy = 0;
  if (st.samples.length >= 2) {
    const first = st.samples[0];
    const last = st.samples[st.samples.length - 1];
    const dt = Math.max(12, last.t - first.t) / 1000;
    vx = Math.max(-2200, Math.min(2200, (last.x - first.x) / dt));
    vy = Math.max(-2200, Math.min(2200, (last.y - first.y) / dt));
  }
  b.vx = vx;
  b.vy = vy;
  b.vr = Math.max(-280, Math.min(280, b.vr * 0.55 + vx * 0.08 + st.grabOffsetX * (-vy * 0.05)));
  b.sleeping = false;
  b.sleepFrames = 0;
  ensureWifzyGravityLoop();
}

document.addEventListener("pointerup", finishWifzyGravityDrag);
document.addEventListener("pointercancel", finishWifzyGravityDrag);

function launchWifzyBounce() {
  if (!IS_WIFZY || !els.chatFeed) return;
  if (wifzyGravityActive && wifzyGravityBodiesByEl.size > 0) {
    wifzyBounceCombo = Math.min(3, wifzyBounceCombo + 1);
    clearTimeout(wifzyBounceComboTimer);
    wifzyBounceComboTimer = setTimeout(() => {
      wifzyBounceCombo = 0;
    }, 1500);
    const boost = 1 + (wifzyBounceCombo - 1) * 0.14;
    const bounds = getWifzyGravityBounds();

    for (let k = 0; k < 4; k += 1) {
      spawnWifzyGravityDust(bounds.left + bounds.width * (0.16 + k * 0.22), bounds.bottom - 2, 4, 1);
    }

    wifzyGravityBodiesByEl.forEach((b) => {
      if (b.dragging) return;
      const lighter = 1 / Math.pow(b.mass, 0.32);
      b.vx += (Math.random() - 0.5) * 680 * boost;
      b.vy = -(560 + Math.random() * 440) * lighter * boost;
      b.vr = (Math.random() < 0.5 ? -1 : 1) * (80 + Math.random() * 140) * boost;
      b.sx = 0.9;
      b.sy = 1.12;
      b.sleeping = false;
      b.sleepFrames = 0;
    });
    ensureWifzyGravityLoop();
    return;
  }

  const targets = els.chatFeed.querySelectorAll(".msg-row, .chat-empty-hint");
  if (!targets || targets.length === 0) return;
  wifzyBounceCombo = Math.min(3, wifzyBounceCombo + 1);
  clearTimeout(wifzyBounceComboTimer);
  wifzyBounceComboTimer = setTimeout(() => {
    wifzyBounceCombo = 0;
  }, 1500);
  const amp = 1 + (wifzyBounceCombo - 1) * 0.22;
  const rows = Array.from(targets).reverse();
  rows.forEach((el, idx) => {
    const tilt = (idx % 2 === 0 ? 1 : -1) * (4.5 * amp);
    el.style.setProperty("--btilt", `${tilt.toFixed(1)}deg`);
    el.style.setProperty("--bh", `${Math.round(-34 * amp)}px`);
    el.style.setProperty("--bdelay", `${Math.min(idx * 0.04, 0.36).toFixed(2)}s`);
    el.style.animation = "";
    el.classList.remove("wifzy-bounce-active");
    void el.offsetWidth;
    el.classList.add("wifzy-bounce-active");
  });
  clearTimeout(wifzyBounceCleanupTimer);
  wifzyBounceCleanupTimer = setTimeout(() => {
    wifzyBounceCleanupTimer = null;
    rows.forEach((el) => {
      el.classList.remove("wifzy-bounce-active");
      el.style.animation = "none";
    });
  }, 2000);
}

function getWifzyPublicSubtitle() {
  return "Same-Wi-Fi clipboard & chat";
}

const WIFZY_SEARCH_ENGINES = {
  google: {
    label: "Google",
    home: "https://www.google.com/",
    url: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
    hint: "Opens search results right away",
  },
  bing: {
    label: "Bing",
    home: "https://www.bing.com/",
    url: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
    hint: "Opens search results right away",
  },
  duckduckgo: {
    label: "DuckDuckGo",
    home: "https://duckduckgo.com/",
    url: (q) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`,
    hint: "Opens search results right away",
  },
  brave: {
    label: "Brave",
    home: "https://search.brave.com/",
    url: (q) => `https://search.brave.com/search?q=${encodeURIComponent(q)}`,
    hint: "Opens search results right away",
  },
  youtube: {
    label: "YouTube",
    home: "https://www.youtube.com/",
    url: (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
    hint: "Opens search results right away",
  },
  reddit: {
    label: "Reddit",
    home: "https://www.reddit.com/",
    url: (q) => `https://www.reddit.com/search/?q=${encodeURIComponent(q)}`,
    hint: "Opens search results right away",
  },
  chatgpt: {
    label: "ChatGPT",
    home: "https://chatgpt.com/",
    url: (q) => `https://chatgpt.com/?q=${encodeURIComponent(q)}`,
    hint: "Prefills text — press Enter on ChatGPT to send",
  },
  gemini: {
    label: "Gemini",
    home: "https://gemini.google.com/app",
    url: () => "https://gemini.google.com/app",
    copyQuery: true,
    hint: "Copies your query — paste in Gemini (no URL prefill support)",
  },
  claude: {
    label: "Claude",
    home: "https://claude.ai/new",
    url: (q) => `https://claude.ai/new?q=${encodeURIComponent(q)}`,
    hint: "Prefills text when signed in — press Enter on Claude",
  },
  perplexity: {
    label: "Perplexity",
    home: "https://www.perplexity.ai/",
    url: (q) => `https://www.perplexity.ai/search?q=${encodeURIComponent(q)}`,
    hint: "Opens Perplexity search right away",
  },
  grok: {
    label: "Grok",
    home: "https://grok.com/",
    url: (q) => `https://grok.com/?q=${encodeURIComponent(q)}`,
    hint: "Prefills text when supported — press Enter on Grok",
  },
  copilot: {
    label: "Copilot",
    home: "https://copilot.microsoft.com/",
    url: (q) => `https://copilot.microsoft.com/?q=${encodeURIComponent(q)}`,
    hint: "Prefills text when supported — press Enter on Copilot",
  },
};

function getSavedWifzySearchEngine() {
  try {
    const raw = localStorage.getItem("wifidrop_wifzy_search_engine") || "google";
    return WIFZY_SEARCH_ENGINES[raw] ? raw : "google";
  } catch {
    return "google";
  }
}

let activeWifzySearchEngine = getSavedWifzySearchEngine();

function setWifzySearchEngine(engineId) {
  if (!WIFZY_SEARCH_ENGINES[engineId]) return;
  activeWifzySearchEngine = engineId;
  try {
    localStorage.setItem("wifidrop_wifzy_search_engine", engineId);
  } catch {
    // Ignore storage errors
  }
  els.aiEngineBtns?.forEach((btn) => {
    const isActive = btn.dataset.searchEngine === engineId;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-checked", String(isActive));
  });
  if (els.confirmAiSearchBtn) {
    els.confirmAiSearchBtn.textContent = `Open ${WIFZY_SEARCH_ENGINES[engineId].label}`;
  }
  if (els.aiSearchHint) {
    els.aiSearchHint.textContent = WIFZY_SEARCH_ENGINES[engineId].hint || "";
  }
}

function autoResizeAiSearchInput() {
  const input = els.aiSearchInput;
  if (!input) return;
  input.style.height = "0px";
  const sh = input.scrollHeight;
  input.style.height = `${Math.min(132, Math.max(42, sh))}px`;
  input.style.overflowY = sh > 132 ? "auto" : "hidden";
}

function openAiSearchModal(prefillQuery = "") {
  if (!IS_WIFZY || !els.aiSearchModal) return;
  setWifzySearchEngine(activeWifzySearchEngine);
  if (els.aiSearchInput) {
    els.aiSearchInput.value = prefillQuery;
    autoResizeAiSearchInput();
  }
  els.aiSearchModal.classList.remove("hidden");
  setTimeout(() => {
    autoResizeAiSearchInput();
    els.aiSearchInput?.focus();
    els.aiSearchInput?.select?.();
  }, 40);
}

function closeAiSearchModal() {
  els.aiSearchModal?.classList.add("hidden");
}

function submitAiSearch() {
  if (!IS_WIFZY) return;
  const engine = WIFZY_SEARCH_ENGINES[activeWifzySearchEngine] || WIFZY_SEARCH_ENGINES.chatgpt;
  const query = (els.aiSearchInput?.value || "").trim();
  const targetUrl = query ? engine.url(query) : engine.home;
  if (query && engine.copyQuery && navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(query).catch(() => {});
  }
  closeAiSearchModal();
  window.open(targetUrl, "_blank", "noopener,noreferrer");
}

function handleWifzyComposerCommand(text) {
  if (!IS_WIFZY) return false;
  const trimmed = text.trim();
  const cmd = trimmed.toLowerCase();
  const searchMatch = /^\/search(?:\s+([\s\S]+))?$/i.exec(trimmed);
  if (searchMatch) {
    openAiSearchModal((searchMatch[1] || "").trim());
    return true;
  }
  if (cmd === "/pop" || cmd === "/party") {
    launchWifzyPopEasterEgg(els.sendBtn);
    return true;
  }
  if (cmd === "/secret" || cmd === "/gold" || cmd === "/unlock") {
    unlockWifzySecretTheme(els.sendBtn);
    return true;
  }
  if (cmd === "/green" || cmd === "/forest" || cmd === "/jungle") {
    unlockWifzyWorldTheme("forest", ["#1e6e33", "#38b85a", "#6ee787", "#84cc16", "#a7f3d0", "#4d7c0f"], els.sendBtn);
    return true;
  }
  if (cmd === "/ocean" || cmd === "/sea" || cmd === "/deep" || cmd === "/abyss") {
    unlockWifzyWorldTheme("ocean", ["#0ec5e8", "#38f2ff", "#0284c7", "#a5f3fc", "#2dd4bf", "#ffffff"], els.sendBtn);
    return true;
  }
  if (cmd === "/space" || cmd === "/cosmos" || cmd === "/galaxy" || cmd === "/stars") {
    unlockWifzyWorldTheme("space", ["#7c3aed", "#a78bfa", "#67e8f9", "#ec4899", "#e0e7ff", "#fde68a"], els.sendBtn);
    return true;
  }
  if (cmd === "/ember" || cmd === "/fire" || cmd === "/campfire" || cmd === "/hearth") {
    unlockWifzyWorldTheme("ember", ["#fff09b", "#ffae38", "#ff6b22", "#d93c18", "#fde68a", "#fb923c"], els.sendBtn);
    return true;
  }
  if (cmd === "/disco") {
    launchWifzyDisco();
    return true;
  }
  if (cmd === "/roll" || cmd === "/barrelroll") {
    launchWifzyBarrelRoll();
    return true;
  }
  if (cmd === "/float" || cmd === "/bubble" || cmd === "/bubbles" || cmd === "/sparkle") {
    launchWifzyFloatBubbles();
    return true;
  }
  if (cmd === "/rain") {
    launchWifzyRain();
    return true;
  }
  if (cmd === "/flowers" || cmd === "/flower" || cmd === "/petals" || cmd === "/bloom") {
    launchWifzyFlowers();
    return true;
  }
  if (cmd === "/clear") {
    clearAllWifzyFx({ keepStuck: true });
    return true;
  }
  if (cmd === "/clean") {
    clearAllWifzyFx({ keepStuck: false });
    return true;
  }
  if (cmd === "/bounce") {
    launchWifzyBounce();
    return true;
  }
  if (cmd === "/gravity") {
    toggleWifzyGravity(false);
    return true;
  }
  if (cmd === "/antigravity" || cmd === "/rise") {
    toggleWifzyGravity(true);
    return true;
  }
  return false;
}

const KONAMI_SEQ = [
  "arrowup",
  "arrowup",
  "arrowdown",
  "arrowdown",
  "arrowleft",
  "arrowright",
  "arrowleft",
  "arrowright",
  "b",
  "a",
];
let konamiIdx = 0;
document.addEventListener("keydown", (e) => {
  if (!IS_WIFZY) return;
  const tag = e.target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || e.target?.isContentEditable) return;
  const key = String(e.key || "").toLowerCase();
  if (key === KONAMI_SEQ[konamiIdx]) {
    konamiIdx += 1;
    if (konamiIdx === KONAMI_SEQ.length) {
      konamiIdx = 0;
      unlockWifzySecretTheme(null);
    }
  } else {
    konamiIdx = key === KONAMI_SEQ[0] ? 1 : 0;
  }
});

let wifzyLogoTapCount = 0;
let wifzyLogoTapTimer = null;
document.addEventListener("click", (e) => {
  if (!IS_WIFZY) return;
  const logoEl = e.target?.closest?.(".brand-logo-mark");
  if (!logoEl) return;
  wifzyLogoTapCount += 1;
  clearTimeout(wifzyLogoTapTimer);
  if (wifzyLogoTapCount >= 5) {
    wifzyLogoTapCount = 0;
    launchWifzyPopEasterEgg(logoEl);
  } else {
    wifzyLogoTapTimer = setTimeout(() => {
      wifzyLogoTapCount = 0;
    }, 1500);
  }
});

function normalizeThemeName(raw) {
  if (!raw) return "paper";
  const mapped = LEGACY_THEME_MAP[raw] || raw;
  return VALID_THEMES.has(mapped) ? mapped : "paper";
}

function syncThemeControls() {
  const root = document.documentElement;
  const modePref = root.getAttribute("data-mode-pref") || "light";
  const theme = normalizeThemeName(root.getAttribute("data-theme") || "paper");

  document.querySelectorAll("[data-mode-pref]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.modePref === modePref);
  });
  document.querySelectorAll(".palette-btn[data-theme]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.theme === theme);
  });
}

function applyAppearance({ modePref, theme }) {
  const root = document.documentElement;
  if (modePref) {
    localStorage.setItem("wifidrop_mode", modePref);
    root.setAttribute("data-mode-pref", modePref);
    const resolved =
      modePref === "system"
        ? window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light"
        : modePref;
    root.setAttribute("data-mode", resolved);
  }
  if (theme) {
    const cleanTheme = normalizeThemeName(theme);
    localStorage.setItem("wifidrop_theme", cleanTheme);
    root.setAttribute("data-theme", cleanTheme);
  }
  syncThemeControls();
  syncWifzyActiveWorld();
}

window.matchMedia?.("(prefers-color-scheme: dark)")?.addEventListener?.("change", () => {
  if (document.documentElement.getAttribute("data-mode-pref") === "system") {
    applyAppearance({ modePref: "system" });
  }
});

/* ==================== Profile & Avatar Picker ==================== */
function loadSavedProfile() {
  try {
    const raw = localStorage.getItem("wifidrop_profile");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.name === "string" && parsed.name.trim()) {
        state.profile = parsed;
        state.draftAvatar = parsed.avatar || PRESET_AVATARS[0].id;
      }
    }
  } catch {
    state.profile = null;
  }
  renderHeaderProfile();
}

function saveProfile(profile, explicit = false, broadcast = true) {
  state.profile = profile;
  state.draftAvatar = profile.avatar;
  localStorage.setItem("wifidrop_profile", JSON.stringify(profile));
  renderHeaderProfile();
  syncLoadedMessagesWithPeers();
  if (broadcast) {
    sendPresenceUpdate(explicit);
  }
}

function renderHeaderProfile() {
  if (!state.profile) {
    els.headerAvatarSlot.classList.add("empty");
    els.headerAvatarSlot.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21a8 8 0 0 0-16 0"/><circle cx="12" cy="8" r="4"/></svg>`;
    els.headerProfileName.textContent = "Pick Profile";
    return;
  }
  els.headerAvatarSlot.classList.remove("empty");
  renderAvatarInto(els.headerAvatarSlot, state.profile.avatar);
  els.headerProfileName.textContent = state.profile.name;
}

function renderAvatarChoices() {
  els.avatarPickerRow.querySelectorAll(".avatar-choice-btn").forEach((b) => b.remove());
  const insertBeforeEl = els.customAvatarInput;

  for (const preset of PRESET_AVATARS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "avatar-choice-btn";
    btn.title = preset.label;
    if (state.draftAvatar === preset.id) btn.classList.add("selected");
    btn.innerHTML = preset.svg;
    btn.addEventListener("click", () => {
      state.draftAvatar = preset.id;
      renderAvatarChoices();
    });
    els.avatarPickerRow.insertBefore(btn, insertBeforeEl);
  }

  if (state.draftAvatar && state.draftAvatar.startsWith("data:image/")) {
    const customBtn = document.createElement("button");
    customBtn.type = "button";
    customBtn.className = "avatar-choice-btn selected";
    customBtn.title = "Custom photo";
    renderAvatarInto(customBtn, state.draftAvatar);
    els.avatarPickerRow.insertBefore(customBtn, insertBeforeEl);
  }
}

function positionPopover(panelEl, triggerEl, opts = {}) {
  const { direction = "down", align = "left" } = opts;
  if (!panelEl || !triggerEl) return;
  const rect = triggerEl.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const panelW = Math.min(panelEl.offsetWidth || 340, vw - 20);
  const rawLeft = align === "right" ? rect.right - panelW : rect.left;
  const clampedLeft = Math.max(10, Math.min(rawLeft, vw - panelW - 10));
  panelEl.style.left = `${Math.round(clampedLeft)}px`;
  panelEl.style.right = "auto";

  if (direction === "up") {
    const bottomPx = Math.max(12, Math.round(vh - rect.top + 10));
    panelEl.style.top = "auto";
    panelEl.style.bottom = `${bottomPx}px`;
    panelEl.style.maxHeight = `${Math.max(220, vh - bottomPx - 14)}px`;
  } else {
    const topPx = Math.max(10, Math.round(rect.bottom + 8));
    panelEl.style.bottom = "auto";
    panelEl.style.top = `${topPx}px`;
    panelEl.style.maxHeight = `${Math.max(220, vh - topPx - 14)}px`;
  }
}

function clearPopoverTriggerHighlight() {
  [
    els.themeMenuBtn,
    els.roomStatusPill,
    els.notificationsBtn,
    els.profileTriggerBtn,
    els.openPrivateChatsBtn,
  ].forEach((btn) => btn?.classList.remove("popover-active"));
}

function syncPopoverBackdrop() {
  const anyOpen =
    !els.themeDrawer.classList.contains("hidden") ||
    !els.profileModal.classList.contains("hidden") ||
    !els.membersModal.classList.contains("hidden") ||
    !els.notificationsModal.classList.contains("hidden") ||
    !els.roomsModal.classList.contains("hidden");
  els.popoverBackdrop.classList.toggle("hidden", !anyOpen);
}

function closeAttachMenu() {
  els.attachMenu?.classList.add("hidden");
  els.attachFileBtn?.setAttribute("aria-expanded", "false");
}

function closeAllPopovers(exceptPanel = null) {
  closeMsgActionMenu();
  closeAttachMenu();
  if (exceptPanel !== els.themeDrawer) {
    els.themeDrawer.classList.add("hidden");
  }
  if (exceptPanel !== els.profileModal) {
    els.profileModal.classList.add("hidden");
  }
  if (exceptPanel !== els.membersModal) {
    els.membersModal.classList.add("hidden");
  }
  if (exceptPanel !== els.notificationsModal) {
    els.notificationsModal.classList.add("hidden");
  }
  if (exceptPanel !== els.roomsModal) {
    state.pendingJoinRoom = null;
    els.roomsModal.classList.add("hidden");
  }
  clearPopoverTriggerHighlight();
  if (!exceptPanel) {
    state.activePopover = null;
  }
  syncPopoverBackdrop();
}

function openAnchoredPopover(panelEl, triggerEl, opts) {
  hideMentionMenu();
  closeAllPopovers(panelEl);
  state.openingPopoverTick = true;
  setTimeout(() => {
    state.openingPopoverTick = false;
  }, 0);
  panelEl.classList.remove("hidden");
  positionPopover(panelEl, triggerEl, opts);
  triggerEl.classList.add("popover-active");
  state.activePopover = { panel: panelEl, trigger: triggerEl, opts };
  syncPopoverBackdrop();
}

function repositionActivePopover() {
  const cur = state.activePopover;
  if (!cur || cur.panel.classList.contains("hidden")) return;
  positionPopover(cur.panel, cur.trigger, cur.opts);
}

function openProfileModal() {
  els.profileNameInput.value = state.profile?.name || "";
  els.profileError.classList.add("hidden");
  state.draftAvatar = state.profile?.avatar || PRESET_AVATARS[0].id;
  renderAvatarChoices();
  openAnchoredPopover(els.profileModal, els.profileTriggerBtn, {
    direction: "down",
    align: "right",
  });
  setTimeout(() => els.profileNameInput.focus(), 40);
}

function closeProfileModal() {
  els.profileModal.classList.add("hidden");
  els.profileTriggerBtn.classList.remove("popover-active");
  if (state.activePopover?.panel === els.profileModal) {
    state.activePopover = null;
  }
  syncPopoverBackdrop();
}

async function flushPendingSend() {
  const pending = state.pendingSend;
  state.pendingSend = null;
  if (!pending) return;
  if (pending.rawBatch) {
    await handleIncomingBatch(pending.rawBatch.entries, pending.rawBatch);
  } else if (pending.rawFile) {
    await sendFileOrImage(pending.rawFile);
  } else {
    await dispatchMessage(pending);
  }
}

/* ==================== 4-Box Pin Helper ==================== */
function getPinValue(container) {
  return Array.from(container.querySelectorAll(".pin-box"))
    .map((input) => input.value)
    .join("");
}

function clearPinBoxes(container, focusFirst = true) {
  const boxes = Array.from(container.querySelectorAll(".pin-box"));
  boxes.forEach((b) => (b.value = ""));
  if (focusFirst && boxes[0]) boxes[0].focus();
}

function wirePinBoxes(container, onComplete) {
  const boxes = Array.from(container.querySelectorAll(".pin-box"));
  boxes.forEach((box, idx) => {
    box.addEventListener("input", () => {
      const val = box.value.slice(-1);
      box.value = val;
      if (val && idx < boxes.length - 1) {
        boxes[idx + 1].focus();
      }
      if (onComplete && boxes.every((b) => b.value.length === 1)) {
        onComplete(getPinValue(container));
      }
    });

    box.addEventListener("keydown", (e) => {
      if (e.key === "Backspace" && !box.value && idx > 0) {
        boxes[idx - 1].value = "";
        boxes[idx - 1].focus();
      } else if (e.key === "Enter" && onComplete && boxes.every((b) => b.value.length === 1)) {
        onComplete(getPinValue(container));
      }
    });

    box.addEventListener("paste", (e) => {
      const pasted = (e.clipboardData?.getData("text") || "").trim();
      if (pasted.length >= boxes.length) {
        e.preventDefault();
        boxes.forEach((b, i) => {
          b.value = pasted[i] || "";
        });
        boxes[boxes.length - 1].focus();
        if (onComplete && boxes.every((b) => b.value.length === 1)) {
          onComplete(getPinValue(container));
        }
      }
    });
  });
}

/* ==================== Direct Messages, Presence & Notifications ==================== */
async function ensureEcdhIdentity() {
  if (!state.ecdh) {
    state.ecdh = await getOrCreateEcdhIdentity();
  }
  return state.ecdh;
}

function getPeerKeyId(peerId, pubKeyJwk) {
  return `${peerId}:${pubKeyJwk?.x || ""}.${pubKeyJwk?.y || ""}`;
}

async function getDmKeyForPeer(peerId, peerPubJwk) {
  if (!peerPubJwk) throw new Error("Missing peer encryption key.");
  const cacheKey = getPeerKeyId(peerId, peerPubJwk);
  if (state.sharedDmKeys.has(cacheKey)) {
    return state.sharedDmKeys.get(cacheKey);
  }
  const ecdh = await ensureEcdhIdentity();
  const sharedKey = await deriveSharedDmKey(ecdh.privateKey, peerPubJwk);
  state.sharedDmKeys.set(cacheKey, sharedKey);
  return sharedKey;
}

async function sendPresenceUpdate(explicit = false) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;
  const ecdh = await ensureEcdhIdentity();
  const fallbackName = `Device ${state.clientId.slice(0, 4).toUpperCase()}`;
  state.ws.send(
    JSON.stringify({
      type: "presence_update",
      name: state.profile?.name || fallbackName,
      avatar: state.profile?.avatar || PRESET_AVATARS[0].id,
      pubKeyJwk: ecdh.publicJwk,
      explicit,
    })
  );
}

function getTakenRoomNames() {
  const taken = new Set();
  for (const m of state.members) {
    if (m.viewerId !== state.clientId && !isPlaceholderDeviceName(m.name)) {
      taken.add(m.name.trim().toLowerCase());
    }
  }
  for (const peer of state.knownPeers.values()) {
    if (peer.viewerId !== state.clientId && !isPlaceholderDeviceName(peer.name)) {
      taken.add(peer.name.trim().toLowerCase());
    }
  }
  for (const m of state.messages) {
    if (
      !m.isMine &&
      !m.decryptError &&
      m.displaySender &&
      !isPlaceholderDeviceName(m.displaySender) &&
      !(m.encrypted && m.deleted && !state.knownPeers.has(m.senderId))
    ) {
      taken.add(m.displaySender.trim().toLowerCase());
    }
  }
  for (const d of state.dms) {
    if (!d.isMine && !d.decryptError && d.displaySender && !isPlaceholderDeviceName(d.displaySender)) {
      taken.add(d.displaySender.trim().toLowerCase());
    }
  }
  return taken;
}

function isNameTakenInRoom(candidateName) {
  const needle = String(candidateName || "").trim().toLowerCase();
  if (!needle) return false;
  return getTakenRoomNames().has(needle);
}

function makeUniqueLocalName(baseName) {
  const clean = String(baseName || "Guest").trim().slice(0, 24) || "Guest";
  const taken = getTakenRoomNames();
  if (!taken.has(clean.toLowerCase())) return clean;
  for (let i = 2; i < 500; i++) {
    const suffix = ` ${i}`;
    const candidate = `${clean.slice(0, Math.max(1, 24 - suffix.length)).trimEnd()}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${clean.slice(0, 18)}-${state.clientId.slice(0, 4)}`;
}

function isPlaceholderDeviceName(name) {
  return !name || /^Device [a-f0-9]{4}$/i.test(String(name).trim());
}

function resolveSenderIdentity(
  senderId,
  fallbackName,
  fallbackAvatar,
  isEncryptedTombstone = false
) {
  const isMine = senderId === state.clientId;
  if (isMine && state.profile) {
    return {
      name: state.profile.name,
      avatar: state.profile.avatar,
    };
  }
  const peer = senderId ? state.knownPeers.get(senderId) : null;
  if (peer) {
    return {
      name: !isPlaceholderDeviceName(peer.name)
        ? peer.name
        : isEncryptedTombstone
        ? ""
        : fallbackName,
      avatar: peer.avatar || fallbackAvatar,
    };
  }
  return {
    name: isEncryptedTombstone ? "" : fallbackName,
    avatar: fallbackAvatar,
  };
}

function syncMentionRefsChanged(msg) {
  if (!Array.isArray(msg.displayMentions)) return false;
  let changed = false;
  for (const ref of msg.displayMentions) {
    if (!ref?.viewerId) continue;
    const liveName = resolveMentionRefLive(ref, ref.name || "");
    const prevShown = ref.currentName || ref.name;
    if (liveName && liveName !== prevShown) {
      ref.currentName = liveName;
      changed = true;
    }
  }
  return changed;
}

function syncLoadedMessagesWithPeers() {
  let activeFeedChanged = false;
  let mentionsChanged = false;
  const activeDmPeerId = state.dmPeer?.viewerId || null;

  for (const m of state.messages) {
    if (m.decryptError) continue;
    const next = resolveSenderIdentity(
      m.senderId,
      m.displaySender,
      m.displayAvatar,
      Boolean(m.encrypted && m.deleted)
    );
    const senderChanged = next.name !== m.displaySender || next.avatar !== m.displayAvatar;
    const mentionRefsChanged = syncMentionRefsChanged(m);
    if (senderChanged) {
      m.displaySender = next.name;
      m.displayAvatar = next.avatar;
    }
    if (senderChanged || mentionRefsChanged) {
      if (!activeDmPeerId) activeFeedChanged = true;
      if (!m.isMine && !m.deleted && isMessageMentioningMe(m)) mentionsChanged = true;
    }
  }

  for (const d of state.dms) {
    if (d.decryptError) continue;
    const next = resolveSenderIdentity(d.senderId, d.displaySender, d.displayAvatar, false);
    const senderChanged = next.name !== d.displaySender || next.avatar !== d.displayAvatar;
    const mentionRefsChanged = syncMentionRefsChanged(d);
    if (senderChanged) {
      d.displaySender = next.name;
      d.displayAvatar = next.avatar;
    }
    if (senderChanged || mentionRefsChanged) {
      if (activeDmPeerId && getDmPeerId(d) === activeDmPeerId) activeFeedChanged = true;
    }
  }

  if (state.dmPeer) {
    updateRoomHeader();
  }
  if (activeFeedChanged) {
    renderFeedPreservingScroll(isFeedNearBottom(120), false);
  }
  if (
    (activeFeedChanged || mentionsChanged) &&
    !els.notificationsModal.classList.contains("hidden")
  ) {
    renderNotificationsList();
  }
}

function rememberMembers(members) {
  const seen = new Set();
  const unique = [];
  for (const m of members || []) {
    if (!m || !m.viewerId || seen.has(m.viewerId)) continue;
    seen.add(m.viewerId);
    const prev = state.knownPeers.get(m.viewerId);
    let cleanName = m.name || `Device ${m.viewerId.slice(0, 4).toUpperCase()}`;
    if (isPlaceholderDeviceName(cleanName) && prev && !isPlaceholderDeviceName(prev.name)) {
      cleanName = prev.name;
    }
    const clean = {
      viewerId: m.viewerId,
      name: cleanName,
      avatar: m.avatar || prev?.avatar || PRESET_AVATARS[0].id,
      pubKeyJwk: m.pubKeyJwk || prev?.pubKeyJwk || null,
    };
    unique.push(clean);
    state.knownPeers.set(clean.viewerId, clean);
    if (state.dmPeer && state.dmPeer.viewerId === clean.viewerId) {
      state.dmPeer = {
        ...clean,
        pubKeyJwk: clean.pubKeyJwk || state.dmPeer.pubKeyJwk || null,
      };
    }
  }
  state.members = unique;
}

function getDmPeerId(dm) {
  return dm.senderId === state.clientId ? dm.recipientId : dm.senderId;
}

function markDmRead(peerId, ts = Date.now()) {
  if (!peerId) return;
  const prev = Number(state.dmLastRead[peerId] || 0);
  if (ts > prev) {
    state.dmLastRead[peerId] = ts;
    saveDmLastRead(state.clientId, state.dmLastRead);
  }
  updateBellBadge();
}

function isRoomMentionUnread(msg) {
  return (
    !msg.isMine &&
    !msg.deleted &&
    !state.hiddenMsgIds.has(msg.id) &&
    isMessageMentioningMe(msg) &&
    !state.readMentionIds.has(msg.id) &&
    !state.dismissedMentionIds.has(msg.id)
  );
}

function markMentionRead(msgId) {
  if (!msgId || state.readMentionIds.has(msgId)) return;
  state.readMentionIds.add(msgId);
  saveReadMentionIds(state.clientId, state.readMentionIds);
  updateBellBadge();
}

function clearMentionNotification(msgId) {
  if (!msgId) return;
  const wasRead = state.readMentionIds.has(msgId);
  const wasDismissed = state.dismissedMentionIds.has(msgId);
  state.readMentionIds.add(msgId);
  state.dismissedMentionIds.add(msgId);
  saveReadMentionIds(state.clientId, state.readMentionIds);
  saveDismissedIdSet(state.clientId, "wifidrop_mentions_cleared", state.dismissedMentionIds);
  updateBellBadge();
  renderNotificationsList();
  showToast("Notification cleared", {
    actionLabel: "Undo",
    onAction: () => {
      if (!wasRead) state.readMentionIds.delete(msgId);
      if (!wasDismissed) state.dismissedMentionIds.delete(msgId);
      saveReadMentionIds(state.clientId, state.readMentionIds);
      saveDismissedIdSet(state.clientId, "wifidrop_mentions_cleared", state.dismissedMentionIds);
      updateBellBadge();
      if (!els.notificationsModal.classList.contains("hidden")) {
        renderNotificationsList();
      }
      showToast("Notification restored");
    },
  });
}

function clearDmNotification(peerId, latestTs = Date.now()) {
  if (!peerId) return;
  const prevReadTs = state.dmLastRead[peerId];
  const addedDmIds = [];
  markDmRead(peerId, latestTs);
  for (const m of state.dms) {
    if (getDmPeerId(m) === peerId && m.id && !state.dismissedDmIds.has(m.id)) {
      state.dismissedDmIds.add(m.id);
      addedDmIds.push(m.id);
    }
  }
  saveDismissedIdSet(state.clientId, "wifidrop_dms_cleared", state.dismissedDmIds);
  updateBellBadge();
  renderNotificationsList();
  showToast("Notification cleared", {
    actionLabel: "Undo",
    onAction: () => {
      if (prevReadTs === undefined) delete state.dmLastRead[peerId];
      else state.dmLastRead[peerId] = prevReadTs;
      saveDmLastRead(state.clientId, state.dmLastRead);
      for (const id of addedDmIds) state.dismissedDmIds.delete(id);
      saveDismissedIdSet(state.clientId, "wifidrop_dms_cleared", state.dismissedDmIds);
      updateBellBadge();
      if (!els.notificationsModal.classList.contains("hidden")) {
        renderNotificationsList();
      }
      showToast("Notification restored");
    },
  });
}

function markAllNotificationsRead() {
  const now = Date.now();
  for (const m of state.dms) {
    if (!m.isMine && m.senderId) {
      state.dmLastRead[m.senderId] = Math.max(
        Number(state.dmLastRead[m.senderId] || 0),
        m.createdAt || now
      );
    }
  }
  saveDmLastRead(state.clientId, state.dmLastRead);

  for (const m of state.messages) {
    if (!m.isMine && !m.deleted && isMessageMentioningMe(m)) {
      state.readMentionIds.add(m.id);
    }
  }
  saveReadMentionIds(state.clientId, state.readMentionIds);
  updateBellBadge();
  renderNotificationsList();
}

function clearAllNotifications() {
  const now = Date.now();
  const prevDmLastRead = { ...state.dmLastRead };
  const addedDmIds = [];
  const addedReadMentionIds = [];
  const addedDismissedMentionIds = [];

  for (const m of state.dms) {
    if (!m.isMine && m.senderId) {
      state.dmLastRead[m.senderId] = Math.max(
        Number(state.dmLastRead[m.senderId] || 0),
        m.createdAt || now
      );
    }
    if (m.id && !state.dismissedDmIds.has(m.id)) {
      state.dismissedDmIds.add(m.id);
      addedDmIds.push(m.id);
    }
  }
  saveDmLastRead(state.clientId, state.dmLastRead);
  saveDismissedIdSet(state.clientId, "wifidrop_dms_cleared", state.dismissedDmIds);

  for (const m of state.messages) {
    if (!m.isMine && !m.deleted && isMessageMentioningMe(m)) {
      if (!state.readMentionIds.has(m.id)) {
        state.readMentionIds.add(m.id);
        addedReadMentionIds.push(m.id);
      }
      if (!state.dismissedMentionIds.has(m.id)) {
        state.dismissedMentionIds.add(m.id);
        addedDismissedMentionIds.push(m.id);
      }
    }
  }
  saveReadMentionIds(state.clientId, state.readMentionIds);
  saveDismissedIdSet(state.clientId, "wifidrop_mentions_cleared", state.dismissedMentionIds);
  updateBellBadge();
  renderNotificationsList();
  showToast("Cleared all notifications", {
    actionLabel: "Undo",
    onAction: () => {
      state.dmLastRead = prevDmLastRead;
      saveDmLastRead(state.clientId, state.dmLastRead);
      for (const id of addedDmIds) state.dismissedDmIds.delete(id);
      for (const id of addedReadMentionIds) state.readMentionIds.delete(id);
      for (const id of addedDismissedMentionIds) state.dismissedMentionIds.delete(id);
      saveDismissedIdSet(state.clientId, "wifidrop_dms_cleared", state.dismissedDmIds);
      saveReadMentionIds(state.clientId, state.readMentionIds);
      saveDismissedIdSet(state.clientId, "wifidrop_mentions_cleared", state.dismissedMentionIds);
      updateBellBadge();
      if (!els.notificationsModal.classList.contains("hidden")) {
        renderNotificationsList();
      }
      showToast("Notifications restored");
    },
  });
}

function countTotalUnreadDms() {
  let total = 0;
  for (const m of state.dms) {
    if (
      m.isMine ||
      m.deleted ||
      state.dismissedDmIds.has(m.id) ||
      state.hiddenMsgIds.has(m.id)
    ) {
      continue;
    }
    const readAt = Number(state.dmLastRead[m.senderId] || 0);
    if (m.createdAt > readAt) total += 1;
  }
  return total;
}

function countTotalUnreadMentions() {
  let total = 0;
  for (const m of state.messages) {
    if (isRoomMentionUnread(m)) total += 1;
  }
  return total;
}

function updateBellBadge() {
  const unread = countTotalUnreadDms() + countTotalUnreadMentions();
  if (unread <= 0) {
    els.bellBadge.classList.add("hidden");
    els.bellBadge.textContent = "0";
    els.markAllReadBtn.classList.add("hidden");
    document.title = BASE_DOCUMENT_TITLE;
  } else {
    els.bellBadge.classList.remove("hidden");
    els.bellBadge.textContent = unread > 9 ? "9+" : String(unread);
    els.markAllReadBtn.classList.remove("hidden");
    document.title = `(${unread}) ${BASE_DOCUMENT_TITLE}`;
  }
}

function syncPushNotifBar() {
  if (!els.notifPushBar || !els.notifPushText || !els.enablePushNotifsBtn) return;
  if (typeof Notification === "undefined") {
    els.notifPushBar.classList.add("hidden");
    return;
  }
  els.notifPushBar.classList.remove("hidden");
  const perm = Notification.permission;
  if (perm === "granted") {
    els.notifPushText.textContent = "Push alerts: On";
    els.enablePushNotifsBtn.classList.add("hidden");
  } else if (perm === "denied") {
    els.notifPushText.textContent = "Push alerts blocked in browser settings";
    els.enablePushNotifsBtn.classList.add("hidden");
  } else {
    els.notifPushText.textContent = "Get push alerts for DMs & mentions";
    els.enablePushNotifsBtn.classList.remove("hidden");
  }
}

async function requestPushNotifications() {
  if (typeof Notification === "undefined") {
    showToast("Browser notifications are not supported here.");
    return;
  }
  try {
    const result = await Notification.requestPermission();
    syncPushNotifBar();
    if (result === "granted") {
      showToast("Push alerts enabled!");
    } else if (result === "denied") {
      showToast("Push alerts blocked in browser settings.");
    }
  } catch {
    showToast("Could not request notification permission.");
  }
}

function sendPushNotification(title, bodyText = "") {
  if (
    document.hidden &&
    typeof Notification !== "undefined" &&
    Notification.permission === "granted"
  ) {
    try {
      new Notification(title, {
        body: String(bodyText || "").slice(0, 120),
      });
    } catch {
      // Ignore Notification failures on browsers requiring a Service Worker
    }
  }
}

const ALL_MENTION_ID = "__all__";
const ALL_MENTION_REF = { viewerId: ALL_MENTION_ID, name: "all" };

function notifyMentionInBackground(senderName, previewText, isAll = false) {
  sendPushNotification(
    isAll ? `${senderName} mentioned @all` : `${senderName} mentioned you`,
    previewText
  );
}

async function resolveStoredDm(stored) {
  const isMine = stored.senderId === state.clientId;
  const peerId = isMine ? stored.recipientId : stored.senderId;
  const peerPubJwk = isMine ? stored.recipientPubJwk : stored.senderPubJwk;

  if (!isMine && stored.senderId) {
    const existing = state.knownPeers.get(stored.senderId);
    state.knownPeers.set(stored.senderId, {
      viewerId: stored.senderId,
      name: stored.senderName || existing?.name || "Member",
      avatar: stored.senderAvatar || existing?.avatar || "preset:fox",
      pubKeyJwk: stored.senderPubJwk || existing?.pubKeyJwk || null,
    });
  } else if (isMine && stored.recipientId && stored.recipientPubJwk) {
    const existing = state.knownPeers.get(stored.recipientId);
    state.knownPeers.set(stored.recipientId, {
      viewerId: stored.recipientId,
      name: existing?.name || `Device ${stored.recipientId.slice(0, 4).toUpperCase()}`,
      avatar: existing?.avatar || "preset:fox",
      pubKeyJwk: stored.recipientPubJwk || existing?.pubKeyJwk || null,
    });
  }

  if (stored.deleted) {
    const id = resolveSenderIdentity(
      stored.senderId,
      isMine ? state.profile?.name || "You" : stored.senderName || "Someone",
      stored.senderAvatar || "preset:fox",
      false
    );
    return {
      ...stored,
      isMine,
      peerId,
      peerPubJwk,
      deleted: true,
      displayKind: "text",
      displayText: "",
      displayImage: "",
      displayFile: null,
      displaySender: isMine ? state.profile?.name || "You" : id.name,
      displayAvatar: id.avatar,
      decryptError: false,
    };
  }

  try {
    const dmKey = await getDmKeyForPeer(peerId, peerPubJwk);
    const dec = await decryptEnvelope(dmKey, stored.payload);
    const safeImage =
      typeof dec.imageData === "string" && SAFE_DATA_IMAGE.test(dec.imageData)
        ? dec.imageData
        : "";
    const id = resolveSenderIdentity(
      stored.senderId,
      typeof dec.senderName === "string" ? dec.senderName : stored.senderName || "Member",
      typeof dec.senderAvatar === "string"
        ? dec.senderAvatar
        : stored.senderAvatar || "preset:owl",
      false
    );
    const safeFile = sanitizeFileMeta(dec.fileMeta);
    return {
      ...stored,
      isMine,
      peerId,
      peerPubJwk,
      deleted: false,
      displayKind:
        dec.kind === "image" && safeImage
          ? "image"
          : dec.kind === "file" && safeFile
          ? "file"
          : "text",
      displayText: typeof dec.text === "string" ? dec.text : "",
      displayImage: safeImage,
      displayFile: safeFile,
      displayMentions: Array.isArray(dec.mentions) ? dec.mentions.slice(0, 12) : [],
      displayReplyTo: normalizeReplyRef(dec.replyTo),
      displaySender: id.name,
      displayAvatar: id.avatar,
      decryptError: false,
    };
  } catch {
    return {
      ...stored,
      isMine,
      peerId,
      peerPubJwk,
      deleted: false,
      displayKind: "text",
      displayText: "[Unable to decrypt personal message]",
      displayImage: "",
      displayFile: null,
      displaySender: stored.senderName || "Unknown",
      displayAvatar: stored.senderAvatar || "preset:panda",
      decryptError: true,
    };
  }
}

function hideMentionMenu() {
  state.mentionState = null;
  state.mentionCandidates = [];
  state.mentionActiveIdx = 0;
  els.mentionMenu.classList.add("hidden");
}

function positionMentionMenu() {
  if (els.mentionMenu.classList.contains("hidden")) return;
  const pillRect = els.composerPill.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const panelW = Math.min(els.mentionMenu.offsetWidth || 290, vw - 20);
  const clampedLeft = Math.max(10, Math.min(pillRect.left, vw - panelW - 10));
  const bottomPx = Math.max(12, Math.round(vh - pillRect.top + 8));
  els.mentionMenu.style.left = `${Math.round(clampedLeft)}px`;
  els.mentionMenu.style.top = "auto";
  els.mentionMenu.style.bottom = `${bottomPx}px`;
  els.mentionMenu.style.maxHeight = `${Math.max(140, Math.min(250, vh - bottomPx - 14))}px`;
}

function renderMentionMenu() {
  els.mentionList.innerHTML = "";
  const items = state.mentionCandidates;
  if (!items.length) {
    hideMentionMenu();
    return;
  }

  if (state.mentionActiveIdx >= items.length) {
    state.mentionActiveIdx = 0;
  }

  items.forEach((member, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.role = "option";
    const isActive = idx === state.mentionActiveIdx;
    btn.className = `mention-item${isActive ? " active" : ""}`;
    btn.setAttribute("aria-selected", String(isActive));

    const left = document.createElement("div");
    left.className = "mention-item-left";

    const avatar = document.createElement("div");
    avatar.className = "avatar-circle sm";
    const nameEl = document.createElement("span");
    nameEl.className = "mention-item-name";
    const tag = document.createElement("span");
    tag.className = "mention-item-tag";

    if (member.viewerId === ALL_MENTION_ID) {
      avatar.classList.add("mention-all-avatar");
      avatar.textContent = "@";
      nameEl.textContent = "@all";
      tag.textContent = "Everyone";
    } else {
      renderAvatarInto(avatar, member.avatar);
      nameEl.textContent = member.name;
      tag.textContent = member.viewerId === state.clientId ? "You" : "Online";
    }

    left.appendChild(avatar);
    left.appendChild(nameEl);
    btn.appendChild(left);
    btn.appendChild(tag);

    btn.addEventListener("mousedown", (e) => {
      // Preserve input focus/selection when tapping or clicking
      e.preventDefault();
    });
    btn.addEventListener("click", () => {
      selectMentionCandidate(member);
    });

    els.mentionList.appendChild(btn);
  });

  els.mentionMenu.classList.remove("hidden");
  positionMentionMenu();
  const activeEl = els.mentionList.querySelector(".mention-item.active");
  activeEl?.scrollIntoView({ block: "nearest" });
}

function updateMentionMenu() {
  const val = els.messageInput.value;
  const cursor = els.messageInput.selectionStart ?? val.length;
  const before = val.slice(0, cursor);
  const match = before.match(/(?:^|\s)(@([^\s@]{0,24}))$/);
  if (!match) {
    hideMentionMenu();
    return;
  }

  const token = match[1];
  const query = match[2].toLowerCase();
  const start = cursor - token.length;

  const candidates = [...state.members]
    .filter((m) => m.name.toLowerCase().includes(query))
    .sort((a, b) => {
      if (a.viewerId === state.clientId) return 1;
      if (b.viewerId === state.clientId) return -1;
      return a.name.localeCompare(b.name);
    });

  if (!state.dmPeer && "all".includes(query)) {
    candidates.unshift(ALL_MENTION_REF);
  }

  if (candidates.length === 0) {
    hideMentionMenu();
    return;
  }

  state.mentionState = { start, end: cursor, query };
  state.mentionCandidates = candidates;
  state.mentionActiveIdx = 0;
  renderMentionMenu();
}

function selectMentionCandidate(member) {
  if (!member || !state.mentionState) return;
  const { start, end } = state.mentionState;
  const val = els.messageInput.value;
  const inserted = `@${member.name} `;
  els.messageInput.value = val.slice(0, start) + inserted + val.slice(end);
  const nextCursor = start + inserted.length;
  els.messageInput.focus();
  els.messageInput.setSelectionRange(nextCursor, nextCursor);
  els.messageInput.style.height = "auto";
  els.messageInput.style.height = `${Math.min(els.messageInput.scrollHeight, 110)}px`;
  state.draftMentions.set(member.name.toLowerCase(), {
    viewerId: member.viewerId,
    name: member.name,
  });
  hideMentionMenu();
}

function textContainsMentionToken(text, name) {
  if (!text || !name) return false;
  const lower = text.toLowerCase();
  const target = `@${name.toLowerCase()}`;
  let idx = lower.indexOf(target);
  while (idx !== -1) {
    const prevOk = idx === 0 || /[\s(\[{]/.test(lower[idx - 1]);
    const nextChar = lower[idx + target.length];
    const nextOk = !nextChar || /[\s.,!?;:)\]}]/.test(nextChar);
    if (prevOk && nextOk) return true;
    idx = lower.indexOf(target, idx + 1);
  }
  return false;
}

function extractActiveMentions(text) {
  const byName = new Map();
  for (const [, ref] of state.draftMentions) {
    byName.set(ref.name.toLowerCase(), ref);
  }
  if (!state.dmPeer && !byName.has("all")) {
    byName.set("all", ALL_MENTION_REF);
  }
  for (const m of state.members) {
    if (!byName.has(m.name.toLowerCase())) {
      byName.set(m.name.toLowerCase(), { viewerId: m.viewerId, name: m.name });
    }
  }
  const found = [];
  for (const ref of byName.values()) {
    if (textContainsMentionToken(text, ref.name)) {
      found.push(ref);
    }
  }
  return found;
}

function isMentionAll(msg) {
  if (!msg || msg.peerId) return false;
  if (
    Array.isArray(msg.displayMentions) &&
    msg.displayMentions.some((m) => m?.viewerId === ALL_MENTION_ID)
  ) {
    return true;
  }
  return textContainsMentionToken(msg.displayText, "all");
}

function isMessageDirectlyMentioningMe(msg) {
  if (Array.isArray(msg.displayMentions) && msg.displayMentions.some((m) => m.viewerId === state.clientId)) {
    return true;
  }
  const myNames = [];
  if (state.profile?.name) myNames.push(state.profile.name);
  else myNames.push(`Device ${state.clientId.slice(0, 4).toUpperCase()}`);

  if (msg.displayText) {
    for (const myName of myNames) {
      if (textContainsMentionToken(msg.displayText, myName)) return true;
    }
  }
  return false;
}

function isMessageMentioningMe(msg) {
  if (isMessageDirectlyMentioningMe(msg)) return true;
  return isMentionAll(msg);
}

function resolveMentionRefLive(ref, fallbackName) {
  if (ref?.viewerId === ALL_MENTION_ID) return "all";
  if (ref?.viewerId) {
    const live = resolveSenderIdentity(ref.viewerId, fallbackName, PRESET_AVATARS[0].id, false);
    if (live.name && !isPlaceholderDeviceName(live.name)) return live.name;
  }
  return fallbackName;
}

function tokenizeFormattedMentions(text, mentions = [], isDm = false) {
  if (!text) return [{ type: "text", text: "" }];
  const candidates = new Map();
  for (const ref of mentions || []) {
    if (ref?.name) candidates.set(ref.name.toLowerCase(), ref);
  }
  if (!isDm && !candidates.has("all")) {
    candidates.set("all", ALL_MENTION_REF);
  }
  for (const m of state.members) {
    if (m?.name && !candidates.has(m.name.toLowerCase())) {
      candidates.set(m.name.toLowerCase(), { viewerId: m.viewerId, name: m.name });
    }
  }

  const orderedNames = Array.from(candidates.values()).sort(
    (a, b) => b.name.length - a.name.length
  );
  if (orderedNames.length === 0) {
    return [{ type: "text", text }];
  }

  const escaped = orderedNames.map((r) =>
    r.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  );
  const pattern = new RegExp(
    `(^|[\\s(\\[{])(@(?:${escaped.join("|")}))(?=$|[\\s.,!?;:)\\]}])`,
    "gi"
  );

  const tokens = [];
  let lastIndex = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const prefix = match[1] || "";
    const mentionText = match[2];
    const tokenStart = match.index + prefix.length;
    if (tokenStart > lastIndex) {
      tokens.push({ type: "text", text: text.slice(lastIndex, tokenStart) });
    }
    const origName = mentionText.slice(1);
    const ref = candidates.get(origName.toLowerCase());
    const isAll = !isDm && ref?.viewerId === ALL_MENTION_ID;
    const liveName = isAll ? "all" : resolveMentionRefLive(ref, origName);
    const isMe =
      !isAll &&
      (ref?.viewerId === state.clientId ||
        (state.profile?.name &&
          liveName.toLowerCase() === state.profile.name.toLowerCase()));
    tokens.push({
      type: "mention",
      text: `@${liveName}`,
      isMe: Boolean(isMe),
      isAll: Boolean(isAll),
    });
    lastIndex = tokenStart + mentionText.length;
  }

  if (lastIndex < text.length) {
    tokens.push({ type: "text", text: text.slice(lastIndex) });
  }
  return tokens;
}

function formatDisplayTextWithMentions(text, mentions = [], isDm = false) {
  return tokenizeFormattedMentions(text, mentions, isDm)
    .map((t) => t.text)
    .join("");
}

function renderFormattedTextInto(container, text, mentions = [], isDm = false) {
  const tokens = tokenizeFormattedMentions(text, mentions, isDm);
  let mentionedMe = false;
  for (const tok of tokens) {
    if (tok.type === "mention") {
      const highlight = tok.isMe || tok.isAll;
      if (highlight) mentionedMe = true;
      const span = document.createElement("span");
      span.className = highlight ? "mention-chip me" : "mention-chip";
      span.textContent = tok.text;
      container.appendChild(span);
    } else if (tok.text) {
      container.appendChild(document.createTextNode(tok.text));
    }
  }
  return mentionedMe;
}

function openDmChat(peer) {
  if (!peer || !peer.viewerId || peer.viewerId === state.clientId) return;
  if (!peer.pubKeyJwk) {
    showToast("Waiting for this member's encryption key...");
    return;
  }
  if (state.dmPeer && state.dmPeer.viewerId !== peer.viewerId) {
    cancelActiveUpload();
  }
  if (!state.dmPeer || state.dmPeer.viewerId !== peer.viewerId) {
    clearReplyBar();
    exitSelectMode(false);
  }
  state.dmPeer = peer;
  markDmRead(peer.viewerId, Date.now());
  closeMembersModal();
  closeNotificationsModal();
  updateRoomHeader();
  renderFeed();
  scrollToBottom();
}

function closeDmChat() {
  if (!state.dmPeer) return;
  cancelActiveUpload();
  hideMentionMenu();
  clearReplyBar();
  exitSelectMode(false);
  state.dmPeer = null;
  updateRoomHeader();
  renderFeed();
  scrollToBottom();
}

function isCurrentRoomCreator() {
  return Boolean(
    state.mode === "private" &&
    state.activePrivateRoom &&
    state.createdRooms.has(state.activePrivateRoom.id)
  );
}

function renderKickedMembersSection() {
  if (!els.kickedMembersSection || !els.kickedMembersList) return;
  const kicked = Array.isArray(state.kickedMembers) ? state.kickedMembers : [];
  const showAdminSection = isCurrentRoomCreator() && kicked.length > 0;
  els.kickedMembersSection.classList.toggle("hidden", !showAdminSection);
  if (!showAdminSection) {
    els.kickedMembersList.innerHTML = "";
    return;
  }

  if (els.kickedCountBadge) {
    els.kickedCountBadge.textContent = String(kicked.length);
  }
  els.kickedMembersList.innerHTML = "";

  for (const member of kicked) {
    const row = document.createElement("div");
    row.className = "member-row kicked-member-row";

    const left = document.createElement("div");
    left.className = "member-left";

    const avatar = document.createElement("div");
    avatar.className = "avatar-circle sm";
    renderAvatarInto(avatar, member.avatar || PRESET_AVATARS[0].id);

    const meta = document.createElement("div");
    meta.className = "member-meta";

    const nameEl = document.createElement("div");
    nameEl.className = "member-name";
    nameEl.textContent = member.name || "Guest";

    const subEl = document.createElement("div");
    subEl.className = "member-sub";
    subEl.textContent = member.kickedAt
      ? `Removed · ${formatSentTime(member.kickedAt)}`
      : "Removed from room";

    meta.appendChild(nameEl);
    meta.appendChild(subEl);
    left.appendChild(avatar);
    left.appendChild(meta);
    row.appendChild(left);

    const actions = document.createElement("div");
    actions.className = "member-actions";
    const unkickBtn = document.createElement("button");
    unkickBtn.type = "button";
    unkickBtn.className = "pill-chip-btn";
    unkickBtn.textContent = "Unkick";
    unkickBtn.addEventListener("click", () => unkickRoomMember(member, unkickBtn));
    actions.appendChild(unkickBtn);

    row.appendChild(actions);
    els.kickedMembersList.appendChild(row);
  }
}

async function fetchKickedMembers(roomIdOverride = null) {
  const roomId = roomIdOverride || state.activePrivateRoom?.id;
  if (
    !roomId ||
    state.mode !== "private" ||
    state.activePrivateRoom?.id !== roomId ||
    !state.createdRooms.has(roomId) ||
    !state.creatorToken
  ) {
    state.kickedMembers = [];
    return;
  }

  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/kicked`, {
      headers: { "X-Creator-Token": state.creatorToken },
    });
    if (state.mode !== "private" || state.activePrivateRoom?.id !== roomId) return;
    if (!res.ok) {
      state.kickedMembers = [];
      return;
    }
    const data = await res.json().catch(() => ({}));
    state.kickedMembers = Array.isArray(data.kicked) ? data.kicked : [];
  } catch {
    // Keep prior kicked list on transient error
  } finally {
    if (
      state.mode === "private" &&
      state.activePrivateRoom?.id === roomId &&
      !els.membersModal.classList.contains("hidden")
    ) {
      renderKickedMembersSection();
      repositionActivePopover();
    }
  }
}

function renderMembersModal() {
  els.membersList.innerHTML = "";
  const sorted = [...state.members].sort((a, b) => {
    if (a.viewerId === state.clientId) return -1;
    if (b.viewerId === state.clientId) return 1;
    return a.name.localeCompare(b.name);
  });

  if (sorted.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-list-note";
    empty.textContent = "Connecting to active members...";
    els.membersList.appendChild(empty);
    renderKickedMembersSection();
    return;
  }

  for (const member of sorted) {
    const isSelf = member.viewerId === state.clientId;
    const row = document.createElement("div");
    row.className = "member-row";

    const left = document.createElement("div");
    left.className = "member-left";

    const avatar = document.createElement("div");
    avatar.className = "avatar-circle sm";
    renderAvatarInto(avatar, member.avatar);

    const meta = document.createElement("div");
    meta.className = "member-meta";

    const nameEl = document.createElement("div");
    nameEl.className = "member-name";
    nameEl.textContent = member.name;

    const subEl = document.createElement("div");
    subEl.className = "member-sub";
    subEl.textContent = isSelf ? "This device" : "Active now";

    meta.appendChild(nameEl);
    meta.appendChild(subEl);
    left.appendChild(avatar);
    left.appendChild(meta);
    row.appendChild(left);

    const actions = document.createElement("div");
    actions.className = "member-actions";
    if (isSelf) {
      const youBadge = document.createElement("span");
      youBadge.className = "pill-chip-btn subtle";
      youBadge.textContent = "You";
      actions.appendChild(youBadge);
    } else {
      const chatBtn = document.createElement("button");
      chatBtn.type = "button";
      chatBtn.className = "btn-primary";
      chatBtn.textContent = "Chat";
      chatBtn.addEventListener("click", () => openDmChat(member));
      actions.appendChild(chatBtn);

      if (isCurrentRoomCreator()) {
        const kickBtn = document.createElement("button");
        kickBtn.type = "button";
        kickBtn.className = "pill-chip-btn danger";
        kickBtn.textContent = "Kick";
        kickBtn.addEventListener("click", () => kickRoomMember(member, kickBtn));
        actions.appendChild(kickBtn);
      }
    }
    row.appendChild(actions);
    els.membersList.appendChild(row);
  }

  if (sorted.length === 1) {
    const note = document.createElement("div");
    note.className = "empty-list-note";
    note.textContent = "No one else online";
    els.membersList.appendChild(note);
  }

  renderKickedMembersSection();
}

function openMembersModal() {
  renderMembersModal();
  openAnchoredPopover(els.membersModal, els.roomStatusPill, {
    direction: "down",
    align: "left",
  });
  if (isCurrentRoomCreator()) {
    fetchKickedMembers();
  }
}

function closeMembersModal() {
  els.membersModal.classList.add("hidden");
  els.roomStatusPill.classList.remove("popover-active");
  if (state.activePopover?.panel === els.membersModal) {
    state.activePopover = null;
  }
  syncPopoverBackdrop();
}

function getDmPreviewText(dm) {
  if (dm.deleted) return "Message unsent";
  if (dm.displayKind === "image") return "Sent an image";
  if (dm.displayKind === "file" && dm.displayFile) return `File: ${dm.displayFile.fileName}`;
  return formatDisplayTextWithMentions(dm.displayText || "", dm.displayMentions, true);
}

async function kickRoomMember(member, btnEl) {
  if (!state.activePrivateRoom) return;
  const roomId = state.activePrivateRoom.id;
  if (btnEl) btnEl.disabled = true;
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/kick`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Creator-Token": state.creatorToken,
      },
      body: JSON.stringify({
        creatorToken: state.creatorToken,
        viewerId: member.viewerId,
        name: member.name,
        avatar: member.avatar,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data.error || "Could not remove member.");
      if (btnEl) btnEl.disabled = false;
      return;
    }
    state.members = state.members.filter((m) => m.viewerId !== member.viewerId);
    const hasHistory =
      state.messages.some((m) => m.senderId === member.viewerId) ||
      state.dms.some((d) => d.senderId === member.viewerId || d.recipientId === member.viewerId);
    if (!hasHistory) {
      state.knownPeers.delete(member.viewerId);
    }
    state.devices = Math.max(0, state.members.length);
    if (Array.isArray(data.kicked)) {
      state.kickedMembers = data.kicked;
    }
    if (state.dmPeer?.viewerId === member.viewerId) {
      state.dmPeer = null;
      clearReplyBar();
    }
    updateRoomHeader();
    renderMembersModal();
    repositionActivePopover();
    renderFeed();
    showToast(`Removed ${member.name}`, {
      actionLabel: "Undo",
      duration: 6000,
      onAction: () => {
        unkickRoomMember(member, null, roomId);
      },
    });
  } catch {
    showToast("Could not reach server.");
    if (btnEl) btnEl.disabled = false;
  }
}

async function unkickRoomMember(member, btnEl, roomIdOverride = null) {
  const roomId = roomIdOverride || state.activePrivateRoom?.id;
  if (!roomId || !member?.viewerId) return;
  if (btnEl) btnEl.disabled = true;
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/unkick`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Creator-Token": state.creatorToken,
      },
      body: JSON.stringify({
        creatorToken: state.creatorToken,
        viewerId: member.viewerId,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data.error || "Could not unkick member.");
      if (btnEl) btnEl.disabled = false;
      return;
    }
    state.kickedMembers = Array.isArray(data.kicked)
      ? data.kicked
      : state.kickedMembers.filter((m) => m.viewerId !== member.viewerId);
    renderMembersModal();
    repositionActivePopover();
    showToast(`Allowed ${member.name || "member"} to rejoin`);
  } catch {
    showToast("Could not reach server.");
    if (btnEl) btnEl.disabled = false;
  }
}

function normalizeReplyRef(ref) {
  if (!ref || typeof ref !== "object" || typeof ref.id !== "string" || !ref.id) return null;
  const previewRaw =
    typeof ref.preview === "string"
      ? ref.preview
      : typeof ref.snippet === "string"
      ? ref.snippet
      : "";
  return {
    id: ref.id.slice(0, 64),
    senderId: typeof ref.senderId === "string" ? ref.senderId.slice(0, 64) : "",
    senderName: typeof ref.senderName === "string" ? ref.senderName.slice(0, 28) : "",
    preview: previewRaw.slice(0, 140),
  };
}

function formatReplyPreview(msg) {
  if (!msg) return "";
  if (msg.deleted) return "Message unsent";
  if (msg.displayKind === "image") {
    return msg.displayFile?.fileName ? `Image · ${msg.displayFile.fileName}` : "Image";
  }
  if (msg.displayKind === "file" && msg.displayFile?.fileName) {
    return `File · ${msg.displayFile.fileName}`;
  }
  return (
    formatDisplayTextWithMentions(msg.displayText || "", msg.displayMentions, Boolean(msg.peerId))
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 140) || "Message"
  );
}

function startReplyTo(msg) {
  if (!msg || msg.deleted || msg.decryptError) return;
  if (state.isSelectMode) exitSelectMode(false);
  const sender = resolveSenderIdentity(
    msg.senderId,
    msg.displaySender || "Guest",
    msg.displayAvatar || PRESET_AVATARS[0].id
  );
  state.replyTo = {
    id: msg.id,
    senderId: msg.senderId || "",
    senderName: sender.name || "Guest",
    preview: formatReplyPreview(msg),
  };
  if (els.replyBarSender) {
    els.replyBarSender.textContent = `Replying to ${state.replyTo.senderName}`;
  }
  if (els.replyBarPreview) {
    els.replyBarPreview.textContent = state.replyTo.preview;
  }
  els.replyBar?.classList.remove("hidden");
  els.messageInput?.focus();
}

function clearReplyBar() {
  state.replyTo = null;
  els.replyBar?.classList.add("hidden");
  if (els.replyBarSender) els.replyBarSender.textContent = "";
  if (els.replyBarPreview) els.replyBarPreview.textContent = "";
}

function flashMessageRow(msgId, notifyMissing = false) {
  requestAnimationFrame(() => {
    const rowEl = els.chatFeed.querySelector(`.msg-row[data-msg-id="${CSS.escape(msgId)}"]`);
    if (rowEl) {
      rowEl.scrollIntoView({ behavior: "smooth", block: "center" });
      rowEl.classList.remove("flash-highlight");
      void rowEl.offsetWidth;
      rowEl.classList.add("flash-highlight");
      setTimeout(() => rowEl.classList.remove("flash-highlight"), 1700);
    } else if (notifyMissing) {
      showToast("Original message has expired.");
    }
  });
}

function createReplyQuoteEl(m, isDmView) {
  const reply = m.displayReplyTo;
  if (!reply || !reply.id) return null;
  const pool = isDmView ? state.dms : state.messages;
  const target = pool.find((item) => item.id === reply.id);
  const liveSender = target
    ? resolveSenderIdentity(target.senderId, target.displaySender, target.displayAvatar)
    : reply.senderId
    ? resolveSenderIdentity(reply.senderId, reply.senderName || "Guest", PRESET_AVATARS[0].id)
    : { name: reply.senderName || "Guest" };
  const senderText = target?.isMine ? `${liveSender.name} (You)` : liveSender.name;
  const isTargetHidden = Boolean(target && state.hiddenMsgIds.has(target.id));
  const snippetText = isTargetHidden
    ? "Message deleted for you"
    : target
    ? target.deleted
      ? "Message unsent"
      : formatReplyPreview(target)
    : reply.preview || "Original message";

  const box = document.createElement("button");
  box.type = "button";
  box.className = "reply-quote-box";
  box.title = "Jump to replied message";

  const sEl = document.createElement("span");
  sEl.className = "reply-quote-sender";
  sEl.textContent = senderText;

  const tEl = document.createElement("span");
  tEl.className = "reply-quote-text";
  tEl.textContent = snippetText;

  box.appendChild(sEl);
  box.appendChild(tEl);
  box.addEventListener("click", (e) => {
    e.stopPropagation();
    if (isTargetHidden) {
      showToast("Original message was deleted for you.");
      return;
    }
    if (isDmView) {
      flashMessageRow(reply.id, true);
    } else {
      jumpToRoomMessage(reply.id, true);
    }
  });
  return box;
}

function jumpToRoomMessage(msgId, notifyMissing = false) {
  markMentionRead(msgId);
  closeNotificationsModal();
  if (state.dmPeer) {
    cancelActiveUpload();
    clearReplyBar();
    state.dmPeer = null;
    updateRoomHeader();
    renderFeed();
  }
  flashMessageRow(msgId, notifyMissing);
}

function renderNotificationsList() {
  els.notificationsList.innerHTML = "";
  syncPushNotifBar();
  const dmThreads = new Map();

  for (const m of state.dms) {
    if (m.id && (state.dismissedDmIds.has(m.id) || state.hiddenMsgIds.has(m.id))) continue;
    const peerId = getDmPeerId(m);
    if (!peerId) continue;
    const readAt = Number(state.dmLastRead[peerId] || 0);
    const isUnread = !m.isMine && !m.deleted && m.createdAt > readAt;
    const existing = dmThreads.get(peerId) || {
      peerId,
      lastMsg: m,
      unread: 0,
    };
    if (m.createdAt >= existing.lastMsg.createdAt) {
      existing.lastMsg = m;
    }
    if (isUnread) existing.unread += 1;
    dmThreads.set(peerId, existing);
  }

  const entries = [];
  for (const thread of dmThreads.values()) {
    entries.push({
      entryKind: "dm",
      sortTime: thread.lastMsg.createdAt || 0,
      thread,
    });
  }

  for (const m of state.messages) {
    if (
      !m.isMine &&
      !m.deleted &&
      !state.hiddenMsgIds.has(m.id) &&
      !state.dismissedMentionIds.has(m.id) &&
      isMessageMentioningMe(m)
    ) {
      entries.push({
        entryKind: "mention",
        sortTime: m.createdAt || 0,
        msg: m,
        unread: !state.readMentionIds.has(m.id),
      });
    }
  }

  entries.sort((a, b) => b.sortTime - a.sortTime);
  const totalUnread = countTotalUnreadDms() + countTotalUnreadMentions();
  els.markAllReadBtn.classList.toggle("hidden", totalUnread <= 0);
  els.clearAllNotifsBtn?.classList.toggle("hidden", entries.length === 0);

  if (entries.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-list-note";
    empty.textContent = "No notifications yet";
    els.notificationsList.appendChild(empty);
    return;
  }

  for (const entry of entries) {
    if (entry.entryKind === "mention") {
      const m = entry.msg;
      const roomLabel =
        state.mode === "private" && state.activePrivateRoom
          ? state.activePrivateRoom.name
          : "Public";

      const row = document.createElement("div");
      row.className = "member-row clickable";
      row.addEventListener("click", () => jumpToRoomMessage(m.id));

      const left = document.createElement("div");
      left.className = "member-left";

      const avatar = document.createElement("div");
      avatar.className = "avatar-circle sm";
      renderAvatarInto(avatar, m.displayAvatar);

      const meta = document.createElement("div");
      meta.className = "member-meta";

      const nameEl = document.createElement("div");
      nameEl.className = "member-name";
      const isOnlyAll = !isMessageDirectlyMentioningMe(m) && isMentionAll(m);
      nameEl.textContent = isOnlyAll
        ? `${m.displaySender} mentioned @all`
        : `${m.displaySender} mentioned you`;

      const subEl = document.createElement("div");
      subEl.className = "member-sub";
      const snippet = formatDisplayTextWithMentions(
        m.displayText || "",
        m.displayMentions
      ).slice(0, 60);
      subEl.textContent = `${roomLabel}: ${snippet} · ${formatSentTime(m.createdAt)}`;

      meta.appendChild(nameEl);
      meta.appendChild(subEl);
      left.appendChild(avatar);
      left.appendChild(meta);
      row.appendChild(left);

      const actions = document.createElement("div");
      actions.className = "member-actions";
      if (entry.unread) {
        const pill = document.createElement("span");
        pill.className = "unread-pill";
        pill.textContent = "1";
        actions.appendChild(pill);
      }
      const jumpBtn = document.createElement("button");
      jumpBtn.type = "button";
      jumpBtn.className = "pill-chip-btn subtle";
      jumpBtn.textContent = "View";
      actions.appendChild(jumpBtn);

      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "notif-clear-btn";
      dismissBtn.title = "Clear notification";
      dismissBtn.setAttribute("aria-label", "Clear notification");
      dismissBtn.textContent = "×";
      dismissBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        clearMentionNotification(m.id);
      });
      actions.appendChild(dismissBtn);

      row.appendChild(actions);

      els.notificationsList.appendChild(row);
      continue;
    }

    const { thread } = entry;
    const known = state.knownPeers.get(thread.peerId);
    const live = state.members.find((m) => m.viewerId === thread.peerId);
    const peer = live || known || {
      viewerId: thread.peerId,
      name: thread.lastMsg.isMine
        ? `Device ${thread.peerId.slice(0, 4).toUpperCase()}`
        : thread.lastMsg.displaySender,
      avatar: thread.lastMsg.displayAvatar || PRESET_AVATARS[0].id,
      pubKeyJwk: thread.lastMsg.peerPubJwk || null,
    };

    const row = document.createElement("div");
    row.className = "member-row clickable";
    row.addEventListener("click", () => openDmChat(peer));

    const left = document.createElement("div");
    left.className = "member-left";

    const avatar = document.createElement("div");
    avatar.className = "avatar-circle sm";
    renderAvatarInto(avatar, peer.avatar);

    const meta = document.createElement("div");
    meta.className = "member-meta";

    const nameEl = document.createElement("div");
    nameEl.className = "member-name";
    nameEl.textContent = peer.name;

    const subEl = document.createElement("div");
    subEl.className = "member-sub";
    const timeStr = formatSentTime(thread.lastMsg.createdAt);
    const dmPrefix =
      !thread.lastMsg.isMine && isMessageMentioningMe(thread.lastMsg)
        ? "Mentioned you: "
        : "";
    subEl.textContent = `${dmPrefix}${getDmPreviewText(thread.lastMsg)} · ${timeStr}`;

    meta.appendChild(nameEl);
    meta.appendChild(subEl);
    left.appendChild(avatar);
    left.appendChild(meta);
    row.appendChild(left);

    const actions = document.createElement("div");
    actions.className = "member-actions";
    if (thread.unread > 0) {
      const pill = document.createElement("span");
      pill.className = "unread-pill";
      pill.textContent = String(thread.unread);
      actions.appendChild(pill);
    }
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "pill-chip-btn subtle";
    openBtn.textContent = "Open";
    actions.appendChild(openBtn);

    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "notif-clear-btn";
    dismissBtn.title = "Clear notification";
    dismissBtn.setAttribute("aria-label", "Clear notification");
    dismissBtn.textContent = "×";
    dismissBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      clearDmNotification(peer.viewerId, thread.lastMsg.createdAt);
    });
    actions.appendChild(dismissBtn);

    row.appendChild(actions);

    els.notificationsList.appendChild(row);
  }
}

function openNotificationsModal() {
  renderNotificationsList();
  openAnchoredPopover(els.notificationsModal, els.notificationsBtn, {
    direction: "down",
    align: "right",
  });
}

function closeNotificationsModal() {
  els.notificationsModal.classList.add("hidden");
  els.notificationsBtn.classList.remove("popover-active");
  if (state.activePopover?.panel === els.notificationsModal) {
    state.activePopover = null;
  }
  syncPopoverBackdrop();
}

/* ==================== WebSocket & Messaging ==================== */
function updateRoomHeader() {
  if (state.dmPeer) {
    els.privateLockIcon.classList.remove("hidden");
    els.roomStatusTitle.classList.remove("hidden");
    els.roomStatusTitle.textContent = state.dmPeer.name;
    els.onlineCountLabel.classList.add("has-divider");
    els.backToPublicBtn.classList.remove("hidden");
    els.backToPublicBtn.textContent = "← Back";
    els.deleteActiveRoomBtn.classList.add("hidden");
    els.messageInput.placeholder = `Message ${state.dmPeer.name}`;
  } else if (state.mode === "public") {
    els.privateLockIcon.classList.add("hidden");
    els.roomStatusTitle.classList.add("hidden");
    els.roomStatusTitle.textContent = "";
    els.onlineCountLabel.classList.remove("has-divider");
    els.backToPublicBtn.classList.add("hidden");
    els.backToPublicBtn.textContent = "← Public";
    els.deleteActiveRoomBtn.classList.add("hidden");
    els.messageInput.placeholder = "Message...";
  } else if (state.activePrivateRoom) {
    els.privateLockIcon.classList.remove("hidden");
    els.roomStatusTitle.classList.remove("hidden");
    els.roomStatusTitle.textContent = state.activePrivateRoom.name;
    els.onlineCountLabel.classList.add("has-divider");
    els.backToPublicBtn.classList.remove("hidden");
    els.backToPublicBtn.textContent = "← Public";
    const isCreator = state.createdRooms.has(state.activePrivateRoom.id);
    els.deleteActiveRoomBtn.classList.toggle("hidden", !isCreator);
    els.messageInput.placeholder = `Message ${state.activePrivateRoom.name}`;
  }
  els.onlineCountLabel.textContent = `${state.devices} online`;
}

function disconnectSocket() {
  clearTimeout(state.reconnectTimer);
  clearInterval(state.pingTimer);
  if (state.ws) {
    state.ws.onopen = null;
    state.ws.onmessage = null;
    state.ws.onclose = null;
    state.ws.onerror = null;
    state.ws.close();
    state.ws = null;
  }
}

function connectSocket() {
  disconnectSocket();
  updateRoomHeader();

  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const viewerParam = `&viewerId=${encodeURIComponent(
    state.clientId
  )}&viewerToken=${encodeURIComponent(state.viewerToken)}`;
  let wsUrl;
  if (state.mode === "public") {
    wsUrl = `${proto}//${location.host}/api/ws?mode=public${viewerParam}`;
  } else if (state.activePrivateRoom) {
    const r = state.activePrivateRoom;
    wsUrl = `${proto}//${location.host}/api/ws?mode=private&roomId=${encodeURIComponent(
      r.id
    )}&auth=${encodeURIComponent(r.authVerifier)}${viewerParam}`;
  } else {
    return;
  }

  els.onlineCountLabel.textContent = "Connecting…";
  const ws = new WebSocket(wsUrl);
  state.ws = ws;
  let opened = false;

  ws.onopen = () => {
    opened = true;
    state.reconnectAttempts = 0;
    updateRoomHeader();
    state.pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "ping" }));
      }
    }, 25_000);
  };

  let msgQueue = Promise.resolve();
  ws.onmessage = (event) => {
    msgQueue = msgQueue
      .then(() => handleSocketMessage(ws, event.data))
      .catch((err) => {
        console.error("WebSocket message handler failed:", err);
      });
  };

  async function handleSocketMessage(activeWs, rawData) {
    if (state.ws !== activeWs) return;
    let msg;
    try {
      msg = JSON.parse(rawData);
    } catch {
      return;
    }

    if (msg.type === "init") {
      state.devices = msg.devices || 1;
      rememberMembers(msg.members || []);
      updateRoomHeader();
      const resolvedMsgs = await Promise.all((msg.messages || []).map(resolveStoredMessage));
      if (state.ws !== activeWs) return;
      const resolvedDms = await Promise.all((msg.dms || []).map(resolveStoredDm));
      if (state.ws !== activeWs) return;
      state.messages = resolvedMsgs;
      state.dms = resolvedDms;
      if (state.profile && isNameTakenInRoom(state.profile.name)) {
        const previousName = state.profile.name;
        const adjusted = makeUniqueLocalName(previousName);
        saveProfile({ ...state.profile, name: adjusted }, false, false);
        showToast(`"${previousName}" is already used here — joined as "${adjusted}"`);
      }
      await sendPresenceUpdate(false);
      if (state.ws !== activeWs) return;
      updateBellBadge();
      renderFeed();
      scrollToBottom();
    } else if (msg.type === "presence") {
      state.devices = msg.devices || 1;
      rememberMembers(msg.members || []);
      syncLoadedMessagesWithPeers();
      updateRoomHeader();
      if (!els.membersModal.classList.contains("hidden")) {
        renderMembersModal();
      }
      if (!els.notificationsModal.classList.contains("hidden")) {
        renderNotificationsList();
      }
      if (!els.mentionMenu.classList.contains("hidden")) {
        updateMentionMenu();
      }
    } else if (msg.type === "message") {
      const resolved = await resolveStoredMessage(msg.message);
      if (state.ws !== activeWs) return;
      state.messages.push(resolved);
      if (!resolved.isMine && isMessageMentioningMe(resolved)) {
        const roomLabel =
          state.mode === "private" && state.activePrivateRoom
            ? state.activePrivateRoom.name
            : "Public";
        const isOnlyAll = !isMessageDirectlyMentioningMe(resolved) && isMentionAll(resolved);
        updateBellBadge();
        showToast(
          isOnlyAll
            ? `${resolved.displaySender} mentioned @all in ${roomLabel}`
            : `${resolved.displaySender} mentioned you in ${roomLabel}`
        );
        notifyMentionInBackground(resolved.displaySender, resolved.displayText || "", isOnlyAll);
        if (!els.notificationsModal.classList.contains("hidden")) {
          renderNotificationsList();
        }
      }
      if (!state.dmPeer) {
        const shouldAutoScroll = resolved.isMine || isFeedNearBottom(140);
        if (!shouldAutoScroll) state.unreadBelowCount += 1;
        renderFeedPreservingScroll(shouldAutoScroll, true);
      }
    } else if (msg.type === "dm") {
      const resolved = await resolveStoredDm(msg.message);
      if (state.ws !== activeWs) return;
      state.dms.push(resolved);
      const viewingThisPeer = state.dmPeer && state.dmPeer.viewerId === resolved.peerId;
      if (viewingThisPeer) {
        if (!resolved.isMine) markDmRead(resolved.peerId, resolved.createdAt);
        const shouldAutoScroll = resolved.isMine || isFeedNearBottom(140);
        if (!shouldAutoScroll) state.unreadBelowCount += 1;
        renderFeedPreservingScroll(shouldAutoScroll, true);
      } else {
        updateBellBadge();
        if (!resolved.isMine) {
          const isMention = isMessageMentioningMe(resolved);
          showToast(
            isMention
              ? `${resolved.displaySender} mentioned you in a direct message`
              : `New message from ${resolved.displaySender}`
          );
          if (isMention) {
            notifyMentionInBackground(resolved.displaySender, resolved.displayText || "");
          } else {
            sendPushNotification(
              `New message from ${resolved.displaySender}`,
              getDmPreviewText(resolved)
            );
          }
        }
        if (!els.notificationsModal.classList.contains("hidden")) {
          renderNotificationsList();
        }
      }
    } else if (msg.type === "dm_unsent") {
      state.dms = state.dms.map((m) =>
        m.id === msg.id
          ? {
              ...m,
              deleted: true,
              displayText: "",
              displayImage: "",
              displayFile: null,
              displaySender: m.displaySender || msg.senderName || "Someone",
            }
          : m
      );
      updateBellBadge();
      if (state.dmPeer) {
        renderFeedPreservingScroll(isFeedNearBottom(100), false);
      }
      if (!els.notificationsModal.classList.contains("hidden")) {
        renderNotificationsList();
      }
    } else if (msg.type === "unsent") {
      state.messages = state.messages.map((m) =>
        m.id === msg.id
          ? {
              ...m,
              deleted: true,
              displayText: "",
              displayImage: "",
              displayFile: null,
              displaySender: m.displaySender || msg.senderName || "Someone",
            }
          : m
      );
      updateBellBadge();
      if (!state.dmPeer) {
        renderFeedPreservingScroll(isFeedNearBottom(100), false);
      }
      if (!els.notificationsModal.classList.contains("hidden")) {
        renderNotificationsList();
      }
    } else if (msg.type === "room_deleted") {
      const removedId = state.activePrivateRoom?.id;
      const fallbackTtl = state.activePrivateRoom?.idleTtlMs;
      if (removedId) {
        state.unlockedRooms.delete(removedId);
        state.createdRooms.delete(removedId);
        saveCreatedRoomIds(state.createdRooms);
      }
      returnToPublicChat();
      const ttlMs = typeof msg.idleTtlMs === "number" ? msg.idleTtlMs : fallbackTtl;
      showToast(
        msg.reason === "expired"
          ? ttlMs
            ? `Room closed after ${formatIdleTtlLabel(ttlMs)} of inactivity`
            : "Room closed due to inactivity"
          : "Room was deleted by its creator"
      );
    } else if (msg.type === "name_conflict") {
      if (state.prevValidProfile) {
        state.profile = { ...state.prevValidProfile };
        localStorage.setItem("wifidrop_profile", JSON.stringify(state.profile));
      } else {
        state.profile = null;
        localStorage.removeItem("wifidrop_profile");
      }
      state.prevValidProfile = null;
      renderHeaderProfile();
      syncLoadedMessagesWithPeers();
      openProfileModal();
      if (msg.requestedName) {
        els.profileNameInput.value = msg.requestedName;
      }
      els.profileError.textContent =
        msg.message || "That name is already used in this room — pick another name.";
      els.profileError.classList.remove("hidden");
      setTimeout(() => els.profileNameInput.select(), 40);
    } else if (msg.type === "name_adjusted" && msg.name) {
      const base = state.profile || { avatar: PRESET_AVATARS[0].id, isGuest: false };
      state.profile = { ...base, name: msg.name };
      state.prevValidProfile = null;
      localStorage.setItem("wifidrop_profile", JSON.stringify(state.profile));
      renderHeaderProfile();
      syncLoadedMessagesWithPeers();
      if (msg.previousName && msg.previousName !== msg.name) {
        showToast(`"${msg.previousName}" is already used here — joined as "${msg.name}"`);
      }
    } else if (msg.type === "kicked") {
      const targetRoomId = msg.roomId || state.activePrivateRoom?.id;
      if (targetRoomId) {
        state.unlockedRooms.delete(targetRoomId);
      }
      clearReplyBar();
      returnToPublicChat();
      showToast(msg.message || "You were removed from the room.");
    } else if (msg.type === "error") {
      showToast(msg.message || "Error");
    }
  }

  ws.onclose = async (event) => {
    clearInterval(state.pingTimer);
    if (state.ws !== ws) return;
    if (event.code === 4000 || event.code === 4001) {
      if (state.activePrivateRoom) {
        state.unlockedRooms.delete(state.activePrivateRoom.id);
        clearReplyBar();
        returnToPublicChat();
      }
      if (event.code === 4001 && event.reason) {
        showToast(event.reason);
      }
      return;
    }
    if (!opened && state.mode === "private" && state.activePrivateRoom) {
      const blockedRoom = state.activePrivateRoom;
      try {
        const res = await fetch("/api/rooms/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            roomId: blockedRoom.id,
            authVerifier: blockedRoom.authVerifier,
            viewerId: state.clientId,
          }),
        });
        if (state.mode !== "private" || state.activePrivateRoom?.id !== blockedRoom.id) {
          return;
        }
        if (res.status === 403 || res.status === 404) {
          const data = await res.json().catch(() => ({}));
          state.unlockedRooms.delete(blockedRoom.id);
          clearReplyBar();
          returnToPublicChat();
          showToast(data.error || "You no longer have access to this room.");
          return;
        }
      } catch {
        // Fall through to standard reconnect on transient network failures
      }
    }
    els.onlineCountLabel.textContent = "Reconnecting…";
    const delay = Math.min(1000 * 2 ** state.reconnectAttempts, 10_000);
    state.reconnectAttempts += 1;
    state.reconnectTimer = setTimeout(connectSocket, delay);
  };

  ws.onerror = () => ws.close();
}

async function resolveStoredMessage(stored) {
  const isMine = stored.senderId === state.clientId;
  if (stored.deleted) {
    const id = resolveSenderIdentity(
      stored.senderId,
      stored.encrypted ? "" : stored.senderName || "Someone",
      stored.senderAvatar || "preset:fox",
      Boolean(stored.encrypted)
    );
    return {
      ...stored,
      isMine,
      deleted: true,
      displayKind: "text",
      displayText: "",
      displayImage: "",
      displayFile: null,
      displaySender: id.name,
      displayAvatar: id.avatar,
      decryptError: false,
    };
  }

  if (!stored.encrypted) {
    const id = resolveSenderIdentity(
      stored.senderId,
      stored.senderName || "Guest",
      stored.senderAvatar || "preset:fox",
      false
    );
    const safeFile = sanitizeFileMeta(stored.fileMeta);
    return {
      ...stored,
      isMine,
      deleted: false,
      displayKind:
        stored.kind === "image" && stored.imageData
          ? "image"
          : stored.kind === "file" && safeFile
          ? "file"
          : "text",
      displayText: stored.payload || "",
      displayImage: stored.imageData || "",
      displayFile: safeFile,
      displayMentions: Array.isArray(stored.mentions) ? stored.mentions.slice(0, 12) : [],
      displayReplyTo: normalizeReplyRef(stored.replyTo),
      displaySender: id.name,
      displayAvatar: id.avatar,
      decryptError: false,
    };
  }

  if (!state.activePrivateRoom) {
    return {
      ...stored,
      isMine,
      displayKind: "text",
      displayText: "[Encrypted message]",
      displayImage: "",
      displayFile: null,
      displaySender: "Encrypted",
      displayAvatar: "preset:owl",
      decryptError: true,
    };
  }

  try {
    const dec = await decryptEnvelope(state.activePrivateRoom.aesKey, stored.payload);
    const safeImage =
      typeof dec.imageData === "string" && SAFE_DATA_IMAGE.test(dec.imageData)
        ? dec.imageData
        : "";
    const id = resolveSenderIdentity(
      stored.senderId,
      typeof dec.senderName === "string" ? dec.senderName : "Member",
      typeof dec.senderAvatar === "string" ? dec.senderAvatar : "preset:owl",
      false
    );
    const safeFile = sanitizeFileMeta(dec.fileMeta);
    return {
      ...stored,
      isMine,
      deleted: false,
      displayKind:
        dec.kind === "image" && safeImage
          ? "image"
          : dec.kind === "file" && safeFile
          ? "file"
          : "text",
      displayText: typeof dec.text === "string" ? dec.text : "",
      displayImage: safeImage,
      displayFile: safeFile,
      displayMentions: Array.isArray(dec.mentions) ? dec.mentions.slice(0, 12) : [],
      displayReplyTo: normalizeReplyRef(dec.replyTo),
      displaySender: id.name,
      displayAvatar: id.avatar,
      decryptError: false,
    };
  } catch {
    return {
      ...stored,
      isMine,
      displayKind: "text",
      displayText: "[Unable to decrypt message]",
      displayImage: "",
      displayFile: null,
      displaySender: "Unknown",
      displayAvatar: "preset:panda",
      decryptError: true,
    };
  }
}

function isFeedNearBottom(threshold = 90) {
  const feed = els.chatFeed;
  if (!feed) return true;
  return feed.scrollHeight - feed.clientHeight - feed.scrollTop <= threshold;
}

function updateScrollBottomBtn() {
  const feed = els.chatFeed;
  if (!feed || !els.scrollBottomBtn) return;
  const hasScroll = feed.scrollHeight > feed.clientHeight + 24;
  const nearBottom = isFeedNearBottom(90);
  if (nearBottom) {
    state.unreadBelowCount = 0;
  }
  const show = hasScroll && !nearBottom;
  els.scrollBottomBtn.classList.toggle("hidden", !show);
  if (show && state.unreadBelowCount > 0) {
    els.scrollBottomBadge.textContent =
      state.unreadBelowCount > 99 ? "99+" : String(state.unreadBelowCount);
    els.scrollBottomBadge.classList.remove("hidden");
  } else {
    els.scrollBottomBadge.classList.add("hidden");
  }
}

function scrollToBottom(smooth = false) {
  state.keepPinnedToBottom = true;
  state.unreadBelowCount = 0;
  state.autoScrollUntil = smooth ? Date.now() + 500 : 0;
  els.scrollBottomBtn?.classList.add("hidden");
  els.scrollBottomBadge?.classList.add("hidden");
  requestAnimationFrame(() => {
    const feed = els.chatFeed;
    if (!feed) return;
    if (smooth) {
      feed.scrollTo({ top: feed.scrollHeight, behavior: "smooth" });
    } else {
      feed.scrollTop = feed.scrollHeight;
    }
  });
}

function renderFeedPreservingScroll(shouldAutoScroll = false, smooth = true) {
  if (shouldAutoScroll) {
    renderFeed();
    scrollToBottom(smooth);
    return;
  }
  const prevTop = els.chatFeed.scrollTop;
  renderFeed();
  els.chatFeed.scrollTop = prevTop;
  updateScrollBottomBtn();
}

async function copyImageToClipboard(dataUrl) {
  try {
    const img = new Image();
    img.src = dataUrl;
    await new Promise((res, rej) => {
      img.onload = res;
      img.onerror = rej;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d").drawImage(img, 0, 0);
    const pngBlob = await new Promise((res) => canvas.toBlob(res, "image/png"));
    if (pngBlob && navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
      return "copied";
    }
  } catch {
    // Fallback to download
  }
  const link = document.createElement("a");
  link.href = dataUrl;
  link.download = `wifzy-${Date.now()}.png`;
  link.click();
  return "downloaded";
}

function sendUnsendPacket(msgId, isDm = false, ws = state.ws) {
  const targetWs = ws?.readyState === WebSocket.OPEN ? ws : state.ws;
  if (targetWs?.readyState === WebSocket.OPEN) {
    targetWs.send(
      JSON.stringify({
        type: isDm ? "dm_unsend" : "unsend",
        id: msgId,
        senderToken: state.senderToken,
      })
    );
  }
}

function flushPendingUnsends() {
  for (const [msgId, entry] of Array.from(state.pendingUnsends.entries())) {
    clearTimeout(entry.timer);
    state.pendingUnsends.delete(msgId);
    sendUnsendPacket(msgId, entry.isDm, entry.ws);
  }
}

function triggerUnsend(msgId, isDm = false) {
  if (!msgId || state.pendingUnsends.has(msgId)) return;
  const capturedWs = state.ws;
  const timer = setTimeout(() => {
    const entry = state.pendingUnsends.get(msgId);
    if (!entry) return;
    state.pendingUnsends.delete(msgId);
    sendUnsendPacket(msgId, entry.isDm, entry.ws);
  }, 5500);

  state.pendingUnsends.set(msgId, { timer, ws: capturedWs, isDm });
  if (state.replyTo?.id === msgId) {
    clearReplyBar();
  }
  state.selectedMsgIds.delete(msgId);
  renderFeedPreservingScroll(isFeedNearBottom(90), false);

  showToast("Message unsent", {
    actionLabel: "Undo",
    duration: 5500,
    onAction: () => {
      const entry = state.pendingUnsends.get(msgId);
      if (!entry) return;
      clearTimeout(entry.timer);
      state.pendingUnsends.delete(msgId);
      renderFeedPreservingScroll(isFeedNearBottom(90), false);
      showToast("Unsend canceled");
    },
  });
}

function closeMsgActionMenu() {
  if (state.openMenuTriggerEl) {
    state.openMenuTriggerEl.classList.remove("popover-active");
    state.openMenuTriggerEl.setAttribute("aria-expanded", "false");
    state.openMenuTriggerEl = null;
  }
  state.openMenuMsgId = null;
  if (els.msgActionMenu) {
    els.msgActionMenu.classList.add("hidden");
    els.msgActionMenu.innerHTML = "";
  }
}

function addMsgMenuItem(label, svgMarkup, onClick, isDanger = false) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `msg-menu-item${isDanger ? " danger" : ""}`;
  btn.setAttribute("role", "menuitem");
  btn.innerHTML = `${svgMarkup}<span></span>`;
  btn.querySelector("span").textContent = label;
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    closeMsgActionMenu();
    onClick();
  });
  els.msgActionMenu.appendChild(btn);
}

function openMsgActionMenu(msg, triggerBtn, isDm = false) {
  if (!els.msgActionMenu || !msg?.id) return;
  const isSameToggle =
    state.openMenuMsgId === msg.id && !els.msgActionMenu.classList.contains("hidden");
  closeMsgActionMenu();
  if (isSameToggle) return;

  hideMentionMenu();
  els.msgActionMenu.innerHTML = "";

  if (!msg.deleted && !msg.decryptError) {
    addMsgMenuItem("Reply", REPLY_SVG, () => startReplyTo(msg));
  }

  addMsgMenuItem("Select", SELECT_LIST_SVG, () => enterSelectMode(msg.id));

  addMsgMenuItem("Delete for me", TRASH_SVG, () => deleteMessagesForMe([msg.id]), true);

  if (msg.isMine && !msg.deleted) {
    addMsgMenuItem("Unsend", UNSEND_SVG, () => triggerUnsend(msg.id, isDm), true);
  }

  state.openMenuMsgId = msg.id;
  state.openMenuTriggerEl = triggerBtn;
  triggerBtn.classList.add("popover-active");
  triggerBtn.setAttribute("aria-expanded", "true");

  const menu = els.msgActionMenu;
  menu.style.visibility = "hidden";
  menu.classList.remove("hidden");

  const rect = triggerBtn.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let top = rect.bottom + 6;
  if (top + menuRect.height > vh - 72) {
    top = Math.max(10, rect.top - menuRect.height - 6);
  }
  const left = Math.min(vw - menuRect.width - 10, Math.max(10, rect.right - menuRect.width));

  menu.style.top = `${Math.round(top)}px`;
  menu.style.left = `${Math.round(left)}px`;
  menu.style.visibility = "";
}

function buildActionButtons(msg, copyActionHandler, copyTitle, isDm = false) {
  const actions = document.createElement("div");
  actions.className = "msg-actions-inline";

  if (copyActionHandler) {
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "copy-icon-btn";
    copyBtn.title = copyTitle;
    copyBtn.disabled = msg.decryptError;
    copyBtn.innerHTML = COPY_SVG;
    copyBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeMsgActionMenu();
      copyActionHandler(copyBtn);
    });
    actions.appendChild(copyBtn);
  }

  if (msg.id) {
    const menuBtn = document.createElement("button");
    menuBtn.type = "button";
    menuBtn.className = "msg-menu-btn";
    menuBtn.title = "More actions";
    menuBtn.setAttribute("aria-label", "Message actions");
    menuBtn.setAttribute("aria-haspopup", "menu");
    menuBtn.setAttribute("aria-expanded", "false");
    menuBtn.innerHTML = MENU_DOTS_SVG;
    menuBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openMsgActionMenu(msg, menuBtn, isDm);
    });
    actions.appendChild(menuBtn);
  }

  return actions;
}

async function fetchFileBlob(fileMeta, buttonEl, dmContext = null) {
  const safeMeta = sanitizeFileMeta(fileMeta);
  if (!safeMeta) {
    showToast("Invalid or unsafe file attachment metadata.");
    return null;
  }

  const isPrivate = state.mode === "private" && state.activePrivateRoom;
  const origText = buttonEl.textContent;
  buttonEl.disabled = true;

  try {
    const chunks = [];
    for (let i = 0; i < safeMeta.totalChunks; i++) {
      buttonEl.textContent = `${Math.round(((i + 1) / safeMeta.totalChunks) * 100)}%`;
      const headers = {
        "X-Mode": isPrivate ? "private" : "public",
      };
      if (isPrivate) {
        headers["X-Room-Id"] = state.activePrivateRoom.id;
        headers["X-Room-Auth"] = state.activePrivateRoom.authVerifier;
      }
      if (dmContext?.dmPair) {
        headers["X-DM-Pair"] = dmContext.dmPair;
      }

      const res = await fetch(`/api/files/${safeMeta.fileId}/chunk/${i}`, { headers });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "File is no longer available.");
      }
      let buf = await res.arrayBuffer();
      if (dmContext?.peerPubJwk) {
        const dmKey = await getDmKeyForPeer(dmContext.peerId, dmContext.peerPubJwk);
        buf = await decryptBinaryChunk(dmKey, buf);
      } else if (isPrivate) {
        buf = await decryptBinaryChunk(state.activePrivateRoom.aesKey, buf);
      }
      chunks.push(buf);
    }

    return new Blob(chunks, { type: safeMeta.mimeType });
  } catch (err) {
    showToast(err instanceof Error ? err.message : "Download failed.");
    return null;
  } finally {
    buttonEl.disabled = false;
    buttonEl.textContent = origText;
  }
}

async function downloadChunkedFile(fileMeta, buttonEl, dmContext = null) {
  const blob = await fetchFileBlob(fileMeta, buttonEl, dmContext);
  if (!blob) return false;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileMeta.fileName || "download";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}

let activeLightboxBlobUrl = null;
let activeLightboxMedia = null;

function inferLightboxFileName(media) {
  if (media?.fileName) return media.fileName;
  let ext = media?.kind === "video" ? "mp4" : "png";
  const match = /^data:(?:image|video)\/([a-z0-9.+-]+)/i.exec(media?.src || "");
  if (match) {
    const sub = match[1].toLowerCase();
    ext = sub === "jpeg" ? "jpg" : sub;
  }
  return `${IS_WIFZY ? "wifzy" : "wifichat"}-${Date.now()}.${ext}`;
}

function downloadActiveLightboxMedia() {
  if (!activeLightboxMedia?.src) return;
  const link = document.createElement("a");
  link.href = activeLightboxMedia.src;
  link.download = inferLightboxFileName(activeLightboxMedia);
  document.body.appendChild(link);
  link.click();
  link.remove();
  showToast("Downloaded!");
}

function openLightboxMedia({ kind, src, fileName = "", isBlobUrl = false }) {
  if (activeLightboxBlobUrl) {
    URL.revokeObjectURL(activeLightboxBlobUrl);
    activeLightboxBlobUrl = null;
  }
  if (isBlobUrl) activeLightboxBlobUrl = src;
  activeLightboxMedia = {
    kind,
    src,
    fileName: String(fileName || "").trim(),
    isBlobUrl,
  };

  els.lightboxVideo.pause();
  els.lightboxVideo.removeAttribute("src");
  els.lightboxImg.removeAttribute("src");

  if (kind === "video") {
    els.lightboxImg.classList.add("hidden");
    els.lightboxVideo.classList.remove("hidden");
    els.lightboxVideo.onerror = () => {
      showToast("This video codec cannot be played here—use Download instead.");
    };
    els.lightboxVideo.src = src;
    els.lightboxVideo.load();
    els.lightboxVideo.play().catch(() => {});
  } else {
    els.lightboxVideo.classList.add("hidden");
    els.lightboxImg.classList.remove("hidden");
    els.lightboxImg.src = src;
  }
  els.imageLightbox.classList.remove("hidden");
}

function closeLightbox() {
  els.lightboxVideo.pause();
  els.lightboxVideo.removeAttribute("src");
  els.lightboxImg.removeAttribute("src");
  els.imageLightbox.classList.add("hidden");
  activeLightboxMedia = null;
  if (activeLightboxBlobUrl) {
    URL.revokeObjectURL(activeLightboxBlobUrl);
    activeLightboxBlobUrl = null;
  }
}

const LONG_MSG_LINE_THRESHOLD = 22;

function attachLongTextToggle(msg, bubble, textEl, metaEl) {
  const raw = String(msg.displayText || "");
  if (!raw) return;
  const lineCount = raw.split("\n").length;
  if (lineCount <= LONG_MSG_LINE_THRESHOLD && raw.length < 480) return;

  const isTooTall = lineCount > LONG_MSG_LINE_THRESHOLD || textEl.scrollHeight > 520;
  if (!isTooTall) return;

  const isExpanded = state.expandedLongMsgIds.has(msg.id);
  textEl.classList.toggle("is-collapsed", !isExpanded);

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.className = "read-more-btn";
  toggleBtn.textContent = isExpanded ? "Show less" : "Read more";
  toggleBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const currentlyExpanded = !textEl.classList.contains("is-collapsed");
    if (currentlyExpanded) {
      state.expandedLongMsgIds.delete(msg.id);
      textEl.classList.add("is-collapsed");
      toggleBtn.textContent = "Read more";
    } else {
      state.expandedLongMsgIds.add(msg.id);
      textEl.classList.remove("is-collapsed");
      toggleBtn.textContent = "Show less";
    }
  });
  bubble.insertBefore(toggleBtn, metaEl);
}

function getVisibleFeedItems() {
  const isDmView = Boolean(state.dmPeer);
  const rawList = isDmView
    ? state.dms.filter((m) => getDmPeerId(m) === state.dmPeer.viewerId)
    : state.messages;
  return rawList.filter(
    (m) => !m.id || (!state.hiddenMsgIds.has(m.id) && !state.pendingUnsends.has(m.id))
  );
}

function updateSelectUi() {
  const visible = getVisibleFeedItems();
  const visibleIds = new Set(visible.map((m) => m.id).filter(Boolean));
  for (const id of Array.from(state.selectedMsgIds)) {
    if (!visibleIds.has(id)) state.selectedMsgIds.delete(id);
  }
  if (state.isSelectMode && visible.length === 0) {
    state.isSelectMode = false;
    state.selectedMsgIds.clear();
  }

  els.chatFeed.classList.toggle("is-selecting", state.isSelectMode);
  els.selectBar?.classList.toggle("hidden", !state.isSelectMode);

  if (state.isSelectMode) {
    const count = state.selectedMsgIds.size;
    if (els.selectCountLabel) {
      els.selectCountLabel.textContent = `${count} selected`;
    }
    if (els.deleteSelectedBtn) {
      els.deleteSelectedBtn.disabled = count === 0;
      els.deleteSelectedBtn.textContent = count > 0 ? `Delete for me (${count})` : "Delete for me";
    }
    if (els.selectAllMsgsBtn) {
      const allSelected = visibleIds.size > 0 && count === visibleIds.size;
      els.selectAllMsgsBtn.textContent = allSelected ? "Deselect all" : "Select all";
    }
  }
}

function enterSelectMode(initialMsgId = null) {
  if (getVisibleFeedItems().length === 0) return;
  closeMsgActionMenu();
  clearReplyBar();
  state.isSelectMode = true;
  state.selectedMsgIds.clear();
  if (initialMsgId) {
    state.selectedMsgIds.add(initialMsgId);
  }
  renderFeedPreservingScroll(isFeedNearBottom(90), false);
}

function exitSelectMode(rerender = true) {
  const wasActive = state.isSelectMode || state.selectedMsgIds.size > 0;
  state.isSelectMode = false;
  state.selectedMsgIds.clear();
  if (!wasActive) return;
  if (rerender) {
    renderFeedPreservingScroll(isFeedNearBottom(90), false);
  } else {
    updateSelectUi();
  }
}

function toggleMessageSelection(msgId) {
  if (!msgId || !state.isSelectMode) return;
  if (state.selectedMsgIds.has(msgId)) {
    state.selectedMsgIds.delete(msgId);
  } else {
    state.selectedMsgIds.add(msgId);
  }
  const rowEl = els.chatFeed.querySelector(`.msg-row[data-msg-id="${CSS.escape(msgId)}"]`);
  if (rowEl) {
    const selected = state.selectedMsgIds.has(msgId);
    rowEl.classList.toggle("is-selected", selected);
    const box = rowEl.querySelector(".msg-select-box");
    if (box) {
      box.classList.toggle("checked", selected);
      box.setAttribute("aria-pressed", String(selected));
      box.innerHTML = selected ? SELECT_CHECK_SVG : "";
    }
  }
  updateSelectUi();
}

function selectAllVisibleMessages() {
  if (!state.isSelectMode) return;
  const visibleIds = getVisibleFeedItems().map((m) => m.id).filter(Boolean);
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => state.selectedMsgIds.has(id));
  state.selectedMsgIds.clear();
  if (!allSelected) {
    for (const id of visibleIds) state.selectedMsgIds.add(id);
  }
  els.chatFeed.querySelectorAll(".msg-row[data-msg-id]").forEach((rowEl) => {
    const id = rowEl.dataset.msgId;
    const selected = Boolean(id && state.selectedMsgIds.has(id));
    rowEl.classList.toggle("is-selected", selected);
    const box = rowEl.querySelector(".msg-select-box");
    if (box) {
      box.classList.toggle("checked", selected);
      box.setAttribute("aria-pressed", String(selected));
      box.innerHTML = selected ? SELECT_CHECK_SVG : "";
    }
  });
  updateSelectUi();
}

function deleteMessagesForMe(rawIds) {
  const ids = Array.from(new Set((rawIds || []).filter((id) => typeof id === "string" && id)));
  if (ids.length === 0) return;

  const addedHidden = [];
  const addedReadMention = [];
  const addedDismissedMention = [];
  const addedDismissedDm = [];

  for (const id of ids) {
    if (!state.hiddenMsgIds.has(id)) {
      state.hiddenMsgIds.add(id);
      addedHidden.push(id);
    }
    if (!state.readMentionIds.has(id)) {
      state.readMentionIds.add(id);
      addedReadMention.push(id);
    }
    if (!state.dismissedMentionIds.has(id)) {
      state.dismissedMentionIds.add(id);
      addedDismissedMention.push(id);
    }
    if (!state.dismissedDmIds.has(id)) {
      state.dismissedDmIds.add(id);
      addedDismissedDm.push(id);
    }
    state.selectedMsgIds.delete(id);
  }

  if (state.replyTo?.id && state.hiddenMsgIds.has(state.replyTo.id)) {
    clearReplyBar();
  }

  saveDismissedIdSet(state.clientId, "wifidrop_deleted_for_me", state.hiddenMsgIds);
  saveReadMentionIds(state.clientId, state.readMentionIds);
  saveDismissedIdSet(state.clientId, "wifidrop_mentions_cleared", state.dismissedMentionIds);
  saveDismissedIdSet(state.clientId, "wifidrop_dms_cleared", state.dismissedDmIds);

  if (state.isSelectMode && ids.length >= 1) {
    state.isSelectMode = false;
    state.selectedMsgIds.clear();
  }

  updateBellBadge();
  if (!els.notificationsModal.classList.contains("hidden")) {
    renderNotificationsList();
  }
  renderFeedPreservingScroll(isFeedNearBottom(90), false);
  showToast(ids.length === 1 ? "Deleted for you" : `Deleted ${ids.length} messages for you`, {
    actionLabel: "Undo",
    duration: 6000,
    onAction: () => {
      for (const id of addedHidden) state.hiddenMsgIds.delete(id);
      for (const id of addedReadMention) state.readMentionIds.delete(id);
      for (const id of addedDismissedMention) state.dismissedMentionIds.delete(id);
      for (const id of addedDismissedDm) state.dismissedDmIds.delete(id);
      saveDismissedIdSet(state.clientId, "wifidrop_deleted_for_me", state.hiddenMsgIds);
      saveReadMentionIds(state.clientId, state.readMentionIds);
      saveDismissedIdSet(state.clientId, "wifidrop_mentions_cleared", state.dismissedMentionIds);
      saveDismissedIdSet(state.clientId, "wifidrop_dms_cleared", state.dismissedDmIds);
      updateBellBadge();
      if (!els.notificationsModal.classList.contains("hidden")) {
        renderNotificationsList();
      }
      renderFeedPreservingScroll(isFeedNearBottom(90), false);
      showToast(ids.length === 1 ? "Message restored" : "Messages restored");
    },
  });
}

function renderFeed() {
  saveWifzyGravityStateBeforeRender();
  closeMsgActionMenu();
  els.chatFeed.innerHTML = "";

  const isDmView = Boolean(state.dmPeer);
  const feedItems = getVisibleFeedItems();
  updateSelectUi();

  if (feedItems.length === 0) {
    const hint = document.createElement("div");
    hint.className = "chat-empty-hint";
    const isPublicEmpty = !isDmView && state.mode === "public";
    if (isPublicEmpty) {
      const logo = document.createElement("img");
      logo.src = "/favicon.svg";
      logo.alt = "Wifzy logo";
      logo.className = "brand-logo-mark";
      logo.width = 56;
      logo.height = 56;
      hint.appendChild(logo);
    }
    const heading = document.createElement(isPublicEmpty ? "h1" : "h3");
    heading.textContent = isDmView
      ? state.dmPeer.name
      : state.mode === "public"
      ? "Wifzy"
      : state.activePrivateRoom?.name || "Private Room";
    const p = document.createElement("p");
    const canSeePrivateTimers = Boolean(
      state.activePrivateRoom &&
        (state.createdRooms.has(state.activePrivateRoom.id) || state.activePrivateRoom.showTimers)
    );
    p.textContent = isDmView
      ? `Personal 1-on-1 messages and files shared here are end-to-end encrypted between you and ${state.dmPeer.name}.`
      : state.mode === "public"
      ? getWifzyPublicSubtitle()
      : `Everything shared in this room is end-to-end encrypted with your ${
          state.activePrivateRoom?.keyMode === "passphrase" ? "room passphrase" : "4-character key"
        }.${
          canSeePrivateTimers
            ? state.activePrivateRoom?.messageTtlMs === 0
              ? " Messages stay until this room is deleted."
              : ` Messages auto-delete after ${formatIdleTtlLabel(
                  state.activePrivateRoom?.messageTtlMs,
                  false,
                  60 * 60 * 1000
                )}.`
            : ""
        }`;
    hint.appendChild(heading);
    hint.appendChild(p);
    els.chatFeed.appendChild(hint);
    state.unreadBelowCount = 0;
    state.keepPinnedToBottom = true;
    els.scrollBottomBtn?.classList.add("hidden");
    els.scrollBottomBadge?.classList.add("hidden");
    return;
  }

  for (const m of feedItems) {
    const row = document.createElement("div");
    const isSelected = Boolean(state.isSelectMode && m.id && state.selectedMsgIds.has(m.id));
    row.className = `msg-row ${m.isMine ? "outgoing" : "incoming"}${isSelected ? " is-selected" : ""}`;
    if (m.id) row.dataset.msgId = m.id;

    if (state.isSelectMode) {
      const selectBox = document.createElement("button");
      selectBox.type = "button";
      selectBox.className = `msg-select-box${isSelected ? " checked" : ""}`;
      selectBox.setAttribute("aria-label", "Select message");
      selectBox.setAttribute("aria-pressed", String(isSelected));
      selectBox.innerHTML = isSelected ? SELECT_CHECK_SVG : "";
      row.appendChild(selectBox);

      row.addEventListener(
        "click",
        (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (m.id) toggleMessageSelection(m.id);
        },
        true
      );
    }

    const avatar = document.createElement("div");
    avatar.className = "avatar-circle sm";
    renderAvatarInto(avatar, m.displayAvatar);

    const wrap = document.createElement("div");
    wrap.className = "msg-bubble-wrap";

    // WhatsApp-style tombstone for Unsent messages
    if (m.deleted) {
      const tomb = document.createElement("div");
      tomb.className = "msg-tombstone";
      const timeSuffix = m.createdAt ? ` · ${formatSentTime(m.createdAt)}` : "";
      const tombText = document.createElement("span");
      if (m.isMine) {
        tombText.textContent = `You unsent this message${timeSuffix}`;
      } else if (m.displaySender) {
        tombText.textContent = `${m.displaySender} unsent this message${timeSuffix}`;
      } else {
        tombText.textContent = `This message was unsent${timeSuffix}`;
      }
      tomb.appendChild(tombText);
      if (m.id) {
        const tombMenuBtn = document.createElement("button");
        tombMenuBtn.type = "button";
        tombMenuBtn.className = "msg-menu-btn inline-tombstone-menu";
        tombMenuBtn.title = "More actions";
        tombMenuBtn.setAttribute("aria-label", "Message actions");
        tombMenuBtn.setAttribute("aria-haspopup", "menu");
        tombMenuBtn.setAttribute("aria-expanded", "false");
        tombMenuBtn.innerHTML = MENU_DOTS_SVG;
        tombMenuBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          openMsgActionMenu(m, tombMenuBtn, isDmView);
        });
        tomb.appendChild(tombMenuBtn);
      }
      wrap.appendChild(tomb);
      row.appendChild(avatar);
      row.appendChild(wrap);
      els.chatFeed.appendChild(row);
      continue;
    }

    const dmContext = isDmView
      ? {
          dmPair: [m.senderId, m.recipientId].sort().join(":"),
          peerId: m.peerId,
          peerPubJwk: m.peerPubJwk,
        }
      : null;

    const senderLabel = m.isMine ? `${m.displaySender} (You)` : m.displaySender;

    if (m.displayKind === "image" && m.displayImage) {
      const card = document.createElement("div");
      card.className = "msg-image-card";

      const head = document.createElement("div");
      head.className = "msg-head-row";

      const senderEl = document.createElement("div");
      senderEl.className = "msg-sender";
      senderEl.textContent = senderLabel;

      const actions = buildActionButtons(
        m,
        async (copyBtn) => {
          const result = await copyImageToClipboard(m.displayImage);
          copyBtn.innerHTML = CHECK_SVG;
          copyBtn.classList.add("copied");
          showToast(
            result === "copied"
              ? "Image copied to clipboard!"
              : "Image saved to downloads!"
          );
          setTimeout(() => {
            copyBtn.innerHTML = COPY_SVG;
            copyBtn.classList.remove("copied");
          }, 1500);
        },
        "Copy image",
        isDmView
      );

      head.appendChild(senderEl);
      head.appendChild(actions);

      const frame = document.createElement("div");
      frame.className = "msg-image-frame";
      const img = document.createElement("img");
      img.src = m.displayImage;
      img.alt = `Shared by ${m.displaySender}`;
      img.addEventListener("load", () => {
        if (state.keepPinnedToBottom) {
          els.chatFeed.scrollTop = els.chatFeed.scrollHeight;
        } else {
          updateScrollBottomBtn();
        }
      });
      frame.appendChild(img);
      frame.addEventListener("click", () => {
        openLightboxMedia({ kind: "image", src: m.displayImage });
      });

      card.appendChild(head);
      const imageReplyEl = createReplyQuoteEl(m, isDmView);
      if (imageReplyEl) card.appendChild(imageReplyEl);
      card.appendChild(frame);

      const meta = document.createElement("div");
      meta.className = "msg-meta-row";
      const timeSpan = document.createElement("span");
      timeSpan.className = "msg-time";
      timeSpan.textContent = formatSentTime(m.createdAt);
      meta.appendChild(timeSpan);
      card.appendChild(meta);

      wrap.appendChild(card);
    } else if (m.displayKind === "file" && m.displayFile) {
      const card = document.createElement("div");
      card.className = "msg-file-card";

      const head = document.createElement("div");
      head.className = "msg-head-row";

      const senderEl = document.createElement("div");
      senderEl.className = "msg-sender";
      senderEl.textContent = senderLabel;

      const actions = buildActionButtons(m, null, "", isDmView);
      head.appendChild(senderEl);
      head.appendChild(actions);

      const bodyRow = document.createElement("div");
      bodyRow.className = "file-body-row";

      const badge = document.createElement("div");
      badge.className = "file-ext-badge";
      badge.textContent = getFileExtension(m.displayFile.fileName);

      const info = document.createElement("div");
      info.className = "file-info-col";
      const nameEl = document.createElement("div");
      nameEl.className = "file-name-text";
      nameEl.textContent = m.displayFile.fileName;
      nameEl.title = m.displayFile.fileName;

      const sizeEl = document.createElement("div");
      sizeEl.className = "file-size-text";
      sizeEl.textContent = formatBytes(m.displayFile.fileSize);

      info.appendChild(nameEl);
      info.appendChild(sizeEl);

      const dlBtn = document.createElement("button");
      dlBtn.type = "button";
      dlBtn.className = "file-download-btn";
      dlBtn.textContent = "Download";
      dlBtn.addEventListener("click", async () => {
        const ok = await downloadChunkedFile(m.displayFile, dlBtn, dmContext);
        if (ok) {
          showToast("File downloaded!");
        }
      });

      bodyRow.appendChild(badge);
      bodyRow.appendChild(info);

      const mime = String(m.displayFile.mimeType || "");
      if (mime.startsWith("video/") || /^image\/(png|jpeg|jpg|webp|gif)$/i.test(mime)) {
        const prevBtn = document.createElement("button");
        prevBtn.type = "button";
        prevBtn.className = "pill-chip-btn subtle";
        prevBtn.textContent = mime.startsWith("video/") ? "Watch" : "View";
        prevBtn.addEventListener("click", async () => {
          const blob = await fetchFileBlob(m.displayFile, prevBtn, dmContext);
          if (!blob) return;
          const url = URL.createObjectURL(blob);
          openLightboxMedia({
            kind: mime.startsWith("video/") ? "video" : "image",
            src: url,
            fileName: m.displayFile.fileName,
            isBlobUrl: true,
          });
        });
        bodyRow.appendChild(prevBtn);
      }

      bodyRow.appendChild(dlBtn);

      card.appendChild(head);
      const fileReplyEl = createReplyQuoteEl(m, isDmView);
      if (fileReplyEl) card.appendChild(fileReplyEl);
      card.appendChild(bodyRow);

      const meta = document.createElement("div");
      meta.className = "msg-meta-row";
      const timeSpan = document.createElement("span");
      timeSpan.className = "msg-time";
      timeSpan.textContent = formatSentTime(m.createdAt);
      meta.appendChild(timeSpan);
      card.appendChild(meta);

      wrap.appendChild(card);
    } else {
      const bubble = document.createElement("div");
      bubble.className = "msg-bubble";

      const head = document.createElement("div");
      head.className = "msg-head-row";

      const senderEl = document.createElement("div");
      senderEl.className = "msg-sender";
      senderEl.textContent = senderLabel;

      const actions = buildActionButtons(
        m,
        async (copyBtn) => {
          try {
            await navigator.clipboard.writeText(
              formatDisplayTextWithMentions(m.displayText, m.displayMentions, isDmView)
            );
            copyBtn.innerHTML = CHECK_SVG;
            copyBtn.classList.add("copied");
            showToast("Copied!");
            setTimeout(() => {
              copyBtn.innerHTML = COPY_SVG;
              copyBtn.classList.remove("copied");
            }, 1500);
          } catch {
            showToast("Clipboard permission denied—copy manually.");
          }
        },
        "Copy text",
        isDmView
      );

      head.appendChild(senderEl);
      head.appendChild(actions);

      const textEl = document.createElement("div");
      textEl.className = "msg-text";
      const mentionedMe = renderFormattedTextInto(
        textEl,
        m.displayText,
        m.displayMentions,
        isDmView
      );
      if (!m.isMine && (mentionedMe || isMessageMentioningMe(m))) {
        bubble.classList.add("mentioned-me");
      }

      bubble.appendChild(head);
      const bubbleReplyEl = createReplyQuoteEl(m, isDmView);
      if (bubbleReplyEl) bubble.appendChild(bubbleReplyEl);
      bubble.appendChild(textEl);

      const meta = document.createElement("div");
      meta.className = "msg-meta-row";
      const timeSpan = document.createElement("span");
      timeSpan.className = "msg-time";
      timeSpan.textContent = formatSentTime(m.createdAt);
      meta.appendChild(timeSpan);
      bubble.appendChild(meta);

      wrap.appendChild(bubble);

      row.appendChild(avatar);
      row.appendChild(wrap);
      els.chatFeed.appendChild(row);
      attachLongTextToggle(m, bubble, textEl, meta);
      continue;
    }

    row.appendChild(avatar);
    row.appendChild(wrap);
    els.chatFeed.appendChild(row);
  }
  reapplyWifzyGravityAfterRender();
  requestAnimationFrame(updateScrollBottomBtn);
}

async function dispatchMessage(item, skipSecretCheck = false, dmPeerOverride = state.dmPeer) {
  if (!state.profile) {
    state.pendingSend = item;
    openProfileModal();
    return;
  }

  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    showToast("Connecting… try again in a second.");
    return;
  }

  const replyTo = normalizeReplyRef(item.replyTo || state.replyTo);

  if (state.mode === "public" && !dmPeerOverride && item.kind === "text" && !skipSecretCheck) {
    const secretType = detectSensitiveText(item.text);
    if (secretType) {
      state.pendingSensitivePublic = { ...item, replyTo };
      els.secretWarningText.textContent = `Detected "${secretType}". Public Wi-Fi chat is visible to anyone on this network—move to a Private Room instead?`;
      els.secretWarningModal.classList.remove("hidden");
      return;
    }
  }

  if (dmPeerOverride) {
    const ecdh = await ensureEcdhIdentity();
    const dmKey = await getDmKeyForPeer(dmPeerOverride.viewerId, dmPeerOverride.pubKeyJwk);
    const encryptedPayload = await encryptEnvelope(dmKey, {
      kind: item.kind,
      text: item.text || "",
      imageData: item.imageData || "",
      fileMeta: item.fileMeta || null,
      mentions: item.mentions || [],
      replyTo: replyTo || null,
      senderName: state.profile.name,
      senderAvatar: state.profile.avatar,
    });
    state.ws.send(
      JSON.stringify({
        type: "dm",
        recipientId: dmPeerOverride.viewerId,
        payload: encryptedPayload,
        fileId: item.fileMeta?.fileId,
        senderName: state.profile.name,
        senderAvatar: state.profile.avatar,
        senderPubJwk: ecdh.publicJwk,
        recipientPubJwk: dmPeerOverride.pubKeyJwk,
        senderId: state.clientId,
        senderToken: state.senderToken,
      })
    );
  } else if (state.mode === "private" && state.activePrivateRoom) {
    const encryptedPayload = await encryptEnvelope(state.activePrivateRoom.aesKey, {
      kind: item.kind,
      text: item.text || "",
      imageData: item.imageData || "",
      fileMeta: item.fileMeta || null,
      mentions: item.mentions || [],
      replyTo: replyTo || null,
      senderName: state.profile.name,
      senderAvatar: state.profile.avatar,
    });
    state.ws.send(
      JSON.stringify({
        type: "message",
        encrypted: true,
        payload: encryptedPayload,
        fileId: item.fileMeta?.fileId,
        senderId: state.clientId,
        senderToken: state.senderToken,
      })
    );
  } else {
    state.ws.send(
      JSON.stringify({
        type: "message",
        encrypted: false,
        kind: item.kind,
        payload: item.text || "",
        imageData: item.imageData || "",
        fileMeta: item.fileMeta || undefined,
        mentions: item.mentions?.length ? item.mentions : undefined,
        replyTo: replyTo || undefined,
        senderName: state.profile.name,
        senderAvatar: state.profile.avatar,
        senderId: state.clientId,
        senderToken: state.senderToken,
      })
    );
  }

  if (replyTo && state.replyTo?.id === replyTo.id) {
    clearReplyBar();
  }

  if (item.kind === "text") {
    els.messageInput.value = "";
    els.messageInput.style.height = "auto";
    state.draftMentions.clear();
    hideMentionMenu();
  }
}

function handleSendText() {
  const text = els.messageInput.value.trim();
  if (!text) return;
  if (handleWifzyComposerCommand(text)) {
    els.messageInput.value = "";
    els.messageInput.style.height = "auto";
    return;
  }
  const mentions = extractActiveMentions(text);
  const replyTo = state.replyTo ? { ...state.replyTo } : null;
  dispatchMessage({ kind: "text", text, mentions, replyTo });
}

function setUploadProgress(visible, label = "", pct = 0) {
  if (!visible) {
    els.uploadProgressWrap.classList.add("hidden");
    els.uploadProgressFill.style.width = "0%";
    els.uploadPauseBtn.textContent = "Pause";
    return;
  }
  els.uploadProgressWrap.classList.remove("hidden");
  els.uploadProgressLabel.textContent = label;
  els.uploadProgressPct.textContent = `${pct}%`;
  els.uploadProgressFill.style.width = `${pct}%`;
}

function cancelActiveUpload() {
  const ctrl = state.uploadCtrl;
  if (!ctrl) return;
  ctrl.cancelled = true;
  ctrl.paused = false;
  ctrl.abortController?.abort();
  ctrl.resumeResolve?.();
  ctrl.resumeResolve = null;
}

async function sendFileOrImage(file, skipEditor = false) {
  if (!file) return;

  if (file.size > MAX_FILE_BYTES) {
    showToast("File exceeds the 200 MB limit.");
    return false;
  }

  if (!state.profile) {
    state.pendingSend = { rawFile: file };
    openProfileModal();
    return false;
  }

  if (file.size === 0) {
    showToast("Cannot upload an empty file.");
    return false;
  }

  const targetDmPeer = state.dmPeer;
  const pendingReply = state.replyTo ? { ...state.replyTo } : null;
  let forceFullQuality = state.hdImages;

  // Open Crop/Rotate/Markup/Trim editor for images and browser-supported videos
  if (!skipEditor) {
    const isEditableImage = /^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type);
    const probeVideo = file.type.startsWith("video/") ? document.createElement("video") : null;
    const isSupportedVideo = Boolean(probeVideo && probeVideo.canPlayType(file.type) !== "");

    if (isEditableImage || isSupportedVideo) {
      try {
        const edited = await mediaEditor.open({
          file,
          mode: isSupportedVideo ? "video" : "image",
          hd: state.hdImages,
        });
        if (!edited || !edited.file) return false;
        file = edited.file;
        if (typeof edited.hd === "boolean") {
          forceFullQuality = edited.hd;
        }
        if (file.size > MAX_FILE_BYTES) {
          showToast("Edited file exceeds the 200 MB limit.");
          return false;
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Sending original file…");
      }
    }
  }

  // Fast inline preview path for small images (<= 450 KB) when HD is off
  const isInlineSafeImage =
    !forceFullQuality &&
    /^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type) &&
    file.size <= 450_000;
  if (isInlineSafeImage) {
    try {
      const imageData = await compressImageFile(file);
      await dispatchMessage({ kind: "image", imageData, replyTo: pendingReply }, false, targetDmPeer);
      return true;
    } catch {
      // Fall through to chunked file upload if compression skipped
    }
  }

  if (state.isUploading) {
    showToast("Wait for the current upload to finish.");
    return false;
  }

  state.isUploading = true;
  const isPrivate = state.mode === "private" && state.activePrivateRoom;
  const dmPair = targetDmPeer
    ? [state.clientId, targetDmPeer.viewerId].sort().join(":")
    : undefined;
  const dmKey = targetDmPeer
    ? await getDmKeyForPeer(targetDmPeer.viewerId, targetDmPeer.pubKeyJwk)
    : null;
  const totalChunks = Math.ceil(file.size / CHUNK_BYTES);
  const ctrl = {
    fileName: file.name,
    fileId: null,
    paused: false,
    cancelled: false,
    pct: 0,
    abortController: null,
    resumeResolve: null,
  };
  state.uploadCtrl = ctrl;
  els.uploadPauseBtn.textContent = "Pause";

  try {
    setUploadProgress(true, `Preparing ${file.name}…`, 0);
    ctrl.abortController = new AbortController();
    const initRes = await fetch("/api/files/init", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctrl.abortController.signal,
      body: JSON.stringify({
        mode: isPrivate ? "private" : "public",
        roomId: isPrivate ? state.activePrivateRoom.id : undefined,
        auth: isPrivate ? state.activePrivateRoom.authVerifier : undefined,
        dmPair,
        senderToken: state.senderToken,
        totalChunks,
        totalBytes: file.size,
      }),
    });
    const initData = await initRes.json();
    if (!initRes.ok) {
      throw new Error(initData.error || "Could not start file upload.");
    }

    const { fileId } = initData;
    ctrl.fileId = fileId;

    let i = 0;
    while (i < totalChunks) {
      if (ctrl.cancelled) {
        throw new Error("UPLOAD_CANCELLED");
      }
      if (ctrl.paused) {
        await new Promise((res) => {
          ctrl.resumeResolve = res;
        });
        continue;
      }

      const start = i * CHUNK_BYTES;
      const end = Math.min(file.size, start + CHUNK_BYTES);
      let chunkBuf = await file.slice(start, end).arrayBuffer();
      if (dmKey) {
        const encryptedChunk = await encryptBinaryChunk(dmKey, chunkBuf);
        chunkBuf = encryptedChunk.buffer;
      } else if (isPrivate) {
        const encryptedChunk = await encryptBinaryChunk(state.activePrivateRoom.aesKey, chunkBuf);
        chunkBuf = encryptedChunk.buffer;
      }

      if (ctrl.cancelled) {
        throw new Error("UPLOAD_CANCELLED");
      }
      if (ctrl.paused) continue;

      const headers = {
        "Content-Type": "application/octet-stream",
        "X-Mode": isPrivate ? "private" : "public",
        "X-Sender-Token": state.senderToken,
      };
      if (isPrivate) {
        headers["X-Room-Id"] = state.activePrivateRoom.id;
        headers["X-Room-Auth"] = state.activePrivateRoom.authVerifier;
      }
      if (dmPair) {
        headers["X-DM-Pair"] = dmPair;
      }

      ctrl.abortController = new AbortController();
      let upRes;
      try {
        upRes = await fetch(`/api/files/${fileId}/chunk/${i}`, {
          method: "PUT",
          headers,
          body: chunkBuf,
          signal: ctrl.abortController.signal,
        });
      } catch (fetchErr) {
        if (fetchErr?.name === "AbortError") {
          if (ctrl.cancelled) throw new Error("UPLOAD_CANCELLED");
          if (ctrl.paused) continue;
        }
        throw fetchErr;
      }

      if (!upRes.ok) {
        const err = await upRes.json().catch(() => ({}));
        throw new Error(err.error || "Upload failed.");
      }

      i += 1;
      ctrl.pct = Math.round((i / totalChunks) * 100);
      if (!ctrl.paused && !ctrl.cancelled) {
        setUploadProgress(true, `Uploading ${file.name}…`, ctrl.pct);
      }
    }

    if (ctrl.cancelled) {
      throw new Error("UPLOAD_CANCELLED");
    }

    await dispatchMessage(
      {
        kind: "file",
        fileMeta: {
          fileId,
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          fileSize: file.size,
          totalChunks,
        },
        replyTo: pendingReply,
      },
      false,
      targetDmPeer
    );
    return true;
  } catch (err) {
    if (ctrl.cancelled || (err instanceof Error && err.message === "UPLOAD_CANCELLED")) {
      if (ctrl.fileId) {
        const cleanHeaders = {
          "X-Mode": isPrivate ? "private" : "public",
          "X-Sender-Token": state.senderToken,
        };
        if (isPrivate && state.activePrivateRoom) {
          cleanHeaders["X-Room-Id"] = state.activePrivateRoom.id;
          cleanHeaders["X-Room-Auth"] = state.activePrivateRoom.authVerifier;
        }
        if (dmPair) {
          cleanHeaders["X-DM-Pair"] = dmPair;
        }
        fetch(`/api/files/${ctrl.fileId}`, {
          method: "DELETE",
          headers: cleanHeaders,
        }).catch(() => {});
      }
      showToast("Upload cancelled");
    } else {
      showToast(err instanceof Error ? err.message : "File upload failed.");
    }
    return false;
  } finally {
    state.isUploading = false;
    state.uploadCtrl = null;
    setUploadProgress(false);
  }
}

function isPreviewableMediaFile(file) {
  return (
    /^image\/(png|jpeg|jpg|webp|gif)$/i.test(file?.type || "") ||
    Boolean(file?.type && file.type.startsWith("video/"))
  );
}

function makeCleanZipName(baseName, fallbackBase = "Wifzy-Batch") {
  const stripExt = String(baseName || "").trim().replace(/\.zip$/i, "");
  const cleaned = stripExt
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, "_")
    .replace(/^\.+|\.+$/g, "")
    .trim()
    .slice(0, 64);
  const fallbackClean = String(fallbackBase || "Wifzy-Batch")
    .trim()
    .replace(/\.zip$/i, "")
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, "_")
    .replace(/^\.+|\.+$/g, "")
    .trim()
    .slice(0, 64);
  return `${cleaned || fallbackClean || "Wifzy-Batch"}.zip`;
}

let pendingZipNamePrompt = null;
function closeZipNameModal(result = null) {
  els.zipNameModal?.classList.add("hidden");
  const pending = pendingZipNamePrompt;
  pendingZipNamePrompt = null;
  pending?.resolve(result);
}

function promptZipFileName({ defaultBase, fileCount, estimatedBytes }) {
  if (!els.zipNameModal || !els.zipNameInput) {
    return Promise.resolve(makeCleanZipName(defaultBase));
  }
  if (pendingZipNamePrompt) {
    closeZipNameModal(null);
  }
  const cleanDefault = makeCleanZipName(defaultBase).replace(/\.zip$/i, "");
  if (els.zipNameSubtitle) {
    els.zipNameSubtitle.textContent = `${fileCount} file${fileCount === 1 ? "" : "s"} · ${formatBytes(
      estimatedBytes
    )} — leave blank for ${cleanDefault}.zip`;
  }
  els.zipNameInput.value = "";
  els.zipNameInput.placeholder = cleanDefault;
  els.zipNameModal.classList.remove("hidden");
  setTimeout(() => els.zipNameInput?.focus(), 40);
  return new Promise((resolve) => {
    pendingZipNamePrompt = { resolve, defaultBase: cleanDefault };
  });
}

async function readDirectoryEntriesRecursive(dirEntry, prefix = "") {
  const collected = [];
  const reader = dirEntry.createReader();
  while (true) {
    const batch = await new Promise((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (!batch || batch.length === 0) break;
    for (const child of batch) {
      if (child.isFile) {
        const file = await new Promise((resolve, reject) => {
          child.file(resolve, reject);
        });
        collected.push({ file, path: `${prefix}${child.name}` });
      } else if (child.isDirectory) {
        const nested = await readDirectoryEntriesRecursive(child, `${prefix}${child.name}/`);
        collected.push(...nested);
      }
    }
  }
  return collected;
}

async function extractDroppedBatch(dataTransfer) {
  const items = dataTransfer?.items ? Array.from(dataTransfer.items) : [];
  const entryList = items
    .map((item) => (typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null))
    .filter(Boolean);

  if (entryList.length === 0) {
    const files = Array.from(dataTransfer?.files || []);
    return {
      entries: files.map((file) => ({ file, path: file.webkitRelativePath || file.name })),
      isFolder: false,
      folderName: "",
    };
  }

  let hasFolder = false;
  let folderName = "";
  const entries = [];
  for (const entry of entryList) {
    if (entry.isDirectory) {
      hasFolder = true;
      folderName = entryList.length === 1 ? entry.name : "";
      const nested = await readDirectoryEntriesRecursive(entry, `${entry.name}/`);
      entries.push(...nested);
    } else if (entry.isFile) {
      const file = await new Promise((resolve, reject) => {
        entry.file(resolve, reject);
      });
      entries.push({ file, path: entry.name });
    }
  }
  return { entries, isFolder: hasFolder, folderName };
}

async function handleIncomingBatch(entries, options = {}) {
  const { isFolder = false, folderName = "" } = options;
  const list = Array.isArray(entries) ? entries.filter((e) => e && e.file) : [];
  if (list.length === 0) {
    showToast(isFolder ? "That folder is empty." : "No files selected.");
    return;
  }

  if (state.isUploading) {
    showToast("Wait for the current upload to finish.");
    return;
  }

  if (!state.profile) {
    state.pendingSend = { rawBatch: { entries: list, isFolder, folderName } };
    openProfileModal();
    return;
  }

  if (!isFolder && list.length === 1) {
    await sendFileOrImage(list[0].file);
    return;
  }

  const allMedia = !isFolder && list.every(({ file }) => isPreviewableMediaFile(file));
  if (allMedia && list.length <= 5) {
    const oversized = list.find(({ file }) => file.size > MAX_FILE_BYTES);
    if (oversized) {
      showToast(`${oversized.file.name} exceeds the 200 MB limit.`);
      return;
    }
    for (let idx = 0; idx < list.length; idx += 1) {
      if (list[idx].file.size === 0) continue;
      if (list.length > 1) {
        showToast(`Sending ${idx + 1} of ${list.length}…`);
      }
      const ok = await sendFileOrImage(list[idx].file, true);
      if (!ok) break;
    }
    return;
  }

  const estimatedBytes = estimateZipSize(list);
  if (estimatedBytes > MAX_FILE_BYTES) {
    showToast(`Selection is ${formatBytes(estimatedBytes)} — over the 200 MB limit.`);
    return;
  }

  const defaultZipBase = isFolder && folderName ? folderName : "Wifzy-Batch";
  const zipName = await promptZipFileName({
    defaultBase: defaultZipBase,
    fileCount: list.length,
    estimatedBytes,
  });
  if (!zipName) return;
  let zipFile = null;
  if (els.uploadPauseBtn) els.uploadPauseBtn.disabled = true;
  if (els.uploadCancelBtn) els.uploadCancelBtn.disabled = true;
  try {
    setUploadProgress(true, `Zipping ${zipName} (${list.length} files)…`, 0);
    const zipBlob = await buildZipBlob(list, {
      maxBytes: MAX_FILE_BYTES,
      onProgress: (done, total) => {
        const pct = total > 0 ? Math.min(99, Math.round((done / total) * 100)) : 50;
        setUploadProgress(true, `Zipping ${zipName} (${list.length} files)…`, pct);
      },
    });
    zipFile = new File([zipBlob], zipName, { type: "application/zip" });
  } catch (err) {
    showToast(err instanceof Error ? err.message : "Could not zip selected files.");
    setUploadProgress(false);
    return;
  } finally {
    if (els.uploadPauseBtn) els.uploadPauseBtn.disabled = false;
    if (els.uploadCancelBtn) els.uploadCancelBtn.disabled = false;
    setUploadProgress(false);
  }

  if (zipFile) {
    await sendFileOrImage(zipFile, true);
  }
}

/* ==================== Private Rooms Modal & Key Flow ==================== */
function setRoomSearchQuery(nextQuery) {
  state.roomSearchQuery = nextQuery;
  if (els.roomSearchInput && els.roomSearchInput.value !== nextQuery) {
    els.roomSearchInput.value = nextQuery;
  }
  if (els.clearRoomSearchBtn) {
    els.clearRoomSearchBtn.classList.toggle("hidden", !nextQuery.trim());
  }
}

async function fetchActiveRooms() {
  els.activeRoomsGrid.innerHTML = `<div class="rooms-empty">Loading active rooms…</div>`;
  try {
    const res = await fetch("/api/rooms");
    const data = await res.json();
    state.activeRooms = Array.isArray(data.rooms) ? data.rooms : [];
    renderActiveRooms(state.activeRooms);
  } catch {
    els.activeRoomsGrid.innerHTML = `<div class="rooms-empty">Could not load rooms. Try Refresh.</div>`;
  }
}

function renderActiveRooms(rooms = state.activeRooms) {
  els.activeRoomsGrid.innerHTML = "";
  const query = state.roomSearchQuery.trim().toLowerCase();
  const visibleRooms = rooms.filter((room) => !state.pendingRoomDeletes.has(room.id));
  const filtered = query
    ? visibleRooms.filter((room) => (room.name || "").toLowerCase().includes(query))
    : visibleRooms;

  if (rooms.length === 0) {
    const empty = document.createElement("div");
    empty.className = "rooms-empty";
    empty.textContent = "No active rooms yet";
    els.activeRoomsGrid.appendChild(empty);
    repositionActivePopover();
    return;
  }

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "rooms-empty";
    empty.textContent = `No rooms matching "${state.roomSearchQuery.trim()}"`;
    els.activeRoomsGrid.appendChild(empty);
    repositionActivePopover();
    return;
  }

  for (const room of filtered) {
    const card = document.createElement("div");
    card.className = "room-card";

    const title = document.createElement("div");
    title.className = "room-card-title";
    title.textContent = room.name;

    const avatar = document.createElement("div");
    avatar.className = "avatar-circle lg";
    renderAvatarInto(avatar, room.avatar);

    const scopeBadge = document.createElement("div");
    const isAnyone = room.accessScope === "anyone";
    scopeBadge.className = `room-scope-badge${isAnyone ? " anyone" : ""}`;
    scopeBadge.textContent = isAnyone ? "Everyone with code" : "Same Wi-Fi";

    const count = document.createElement("div");
    count.className = "room-card-count";
    count.textContent = `${room.activeCount} online`;

    const isUnlocked = state.unlockedRooms.has(room.id);
    const isCreator = state.createdRooms.has(room.id);
    const canViewTimers = isCreator || Boolean(room.showTimers);
    let timersWrap = null;
    if (canViewTimers) {
      timersWrap = document.createElement("div");
      timersWrap.className = "room-card-timers-wrap";
      const timersText = document.createElement("div");
      timersText.className = "room-card-timers";
      const msgTimerLabel =
        room.messageTtlMs === 0
          ? "kept till deleted"
          : `${formatIdleTtlLabel(room.messageTtlMs, true, 60 * 60 * 1000)} msgs`;
      timersText.textContent = `${formatIdleTtlLabel(room.idleTtlMs, true)} idle · ${msgTimerLabel}`;
      timersWrap.appendChild(timersText);

      if (isCreator) {
        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = `room-timers-toggle-btn${room.showTimers ? " is-public" : ""}`;
        toggleBtn.textContent = room.showTimers ? "Shown to all" : "Admin only";
        toggleBtn.title = "Toggle whether other members can see auto-delete timers";
        toggleBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          await toggleRoomTimersVisibility(room, toggleBtn);
        });
        timersWrap.appendChild(toggleBtn);
      }
    }

    const actions = document.createElement("div");
    actions.className = "room-card-actions";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-primary";
    btn.textContent = isUnlocked ? "Open" : "Join";
    btn.addEventListener("click", () => {
      if (isUnlocked) {
        closeRoomsModal();
        enterPrivateRoom(state.unlockedRooms.get(room.id));
      } else {
        openEnterKeyModal(room);
      }
    });
    actions.appendChild(btn);

    if (isCreator) {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "pill-chip-btn danger";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", async () => {
        await deleteRoomById(room.id, room.name, delBtn);
      });
      actions.appendChild(delBtn);
    }

    card.appendChild(title);
    card.appendChild(avatar);
    card.appendChild(scopeBadge);
    card.appendChild(count);
    if (timersWrap) card.appendChild(timersWrap);
    card.appendChild(actions);
    els.activeRoomsGrid.appendChild(card);
  }
  repositionActivePopover();
}

async function toggleRoomTimersVisibility(room, btnEl) {
  const nextVal = !room.showTimers;
  if (btnEl) btnEl.disabled = true;
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(room.id)}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "X-Creator-Token": state.creatorToken,
      },
      body: JSON.stringify({ showTimers: nextVal }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data.error || "Could not update timer visibility.");
      return;
    }
    const updatedShow = Boolean(data.room?.showTimers);
    room.showTimers = updatedShow;
    const unlocked = state.unlockedRooms.get(room.id);
    if (unlocked) unlocked.showTimers = updatedShow;
    if (state.activePrivateRoom?.id === room.id) {
      state.activePrivateRoom.showTimers = updatedShow;
    }
    renderRoomsList(state.activeRooms);
    showToast(updatedShow ? "Timers shown to everyone" : "Timers visible to admin only");
  } catch {
    showToast("Network error while updating timer visibility.");
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
}

async function commitDeleteRoom(roomId, roomName, keepalive = false) {
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}`, {
      method: "DELETE",
      headers: { "X-Creator-Token": state.creatorToken },
      keepalive,
    });
    if (keepalive) return;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      renderActiveRooms(state.activeRooms);
      showToast(data.error || "Could not delete room.");
      return;
    }

    state.unlockedRooms.delete(roomId);
    state.createdRooms.delete(roomId);
    saveCreatedRoomIds(state.createdRooms);

    if (!els.roomsModal.classList.contains("hidden")) {
      fetchActiveRooms();
    }
  } catch {
    if (!keepalive) {
      renderActiveRooms(state.activeRooms);
      showToast("Network error while deleting room.");
    }
  }
}

function flushPendingRoomDeletes() {
  for (const [roomId, entry] of Array.from(state.pendingRoomDeletes.entries())) {
    clearTimeout(entry.timer);
    state.pendingRoomDeletes.delete(roomId);
    commitDeleteRoom(roomId, entry.roomName, true);
  }
}

async function deleteRoomById(roomId, roomName, btnEl) {
  if (!roomId || state.pendingRoomDeletes.has(roomId)) return;
  if (btnEl) btnEl.disabled = true;

  const wasActive = state.mode === "private" && state.activePrivateRoom?.id === roomId;
  const roomSnapshot = wasActive ? { ...state.activePrivateRoom } : null;

  const timer = setTimeout(() => {
    const entry = state.pendingRoomDeletes.get(roomId);
    if (!entry) return;
    state.pendingRoomDeletes.delete(roomId);
    commitDeleteRoom(roomId, entry.roomName, false);
  }, 5500);

  state.pendingRoomDeletes.set(roomId, { timer, roomName, roomSnapshot });
  if (wasActive) {
    returnToPublicChat();
  }
  if (!els.roomsModal.classList.contains("hidden")) {
    renderActiveRooms(state.activeRooms);
  }
  if (btnEl) btnEl.disabled = false;

  showToast(`Deleted "${roomName || "room"}"`, {
    actionLabel: "Undo",
    duration: 5500,
    onAction: () => {
      const entry = state.pendingRoomDeletes.get(roomId);
      if (!entry) return;
      clearTimeout(entry.timer);
      state.pendingRoomDeletes.delete(roomId);
      if (entry.roomSnapshot && state.mode === "public") {
        enterPrivateRoom(entry.roomSnapshot);
      } else if (!els.roomsModal.classList.contains("hidden")) {
        renderActiveRooms(state.activeRooms);
      }
      showToast(`Restored "${roomName || "room"}"`);
    },
  });
}

function setRoomsView(view) {
  closeCreateDropdowns();
  els.roomsListView.classList.toggle("hidden", view !== "list");
  els.roomsJoinView.classList.toggle("hidden", view !== "join");
  els.roomsCreateView.classList.toggle("hidden", view !== "create");
  repositionActivePopover();
}

function openRoomsModal() {
  setRoomSearchQuery("");
  setRoomsView("list");
  openAnchoredPopover(els.roomsModal, els.openPrivateChatsBtn, {
    direction: "up",
    align: "right",
  });
  fetchActiveRooms();
}

function closeRoomsModal() {
  closeCreateDropdowns();
  state.pendingJoinRoom = null;
  els.roomsModal.classList.add("hidden");
  els.openPrivateChatsBtn.classList.remove("popover-active");
  if (state.activePopover?.panel === els.roomsModal) {
    state.activePopover = null;
  }
  syncPopoverBackdrop();
}

function setPassphraseVisibility(input, visible) {
  if (!input) return;
  input.type = visible ? "text" : "password";
  const btn = document.querySelector(`[data-toggle-password="${input.id}"]`);
  if (!btn) return;
  const label = visible ? "Hide passphrase" : "Show passphrase";
  btn.setAttribute("aria-pressed", String(visible));
  btn.setAttribute("aria-label", label);
  btn.title = label;
  btn.querySelector(".eye-open-icon")?.classList.toggle("hidden", visible);
  btn.querySelector(".eye-closed-icon")?.classList.toggle("hidden", !visible);
}

function openEnterKeyModal(room) {
  if (els.roomsModal.classList.contains("hidden")) {
    openAnchoredPopover(els.roomsModal, els.openPrivateChatsBtn, {
      direction: "up",
      align: "right",
    });
  }
  state.pendingJoinRoom = room;
  const isPassphrase = room.keyMode === "passphrase";
  const scopeLabel = room.accessScope === "anyone" ? "Everyone with code" : "Same Wi-Fi";
  const keyLabel = isPassphrase ? "Passphrase" : "4-Char Key";
  els.enterKeyRoomLabel.textContent = `${room.name} · ${keyLabel} · ${scopeLabel}`;
  els.enterKeyError.classList.add("hidden");
  els.enterKeyError.textContent = "";
  els.joinPinRow.classList.toggle("hidden", isPassphrase);
  els.joinPassphraseWrap.classList.toggle("hidden", !isPassphrase);
  els.joinPassphraseInput.value = "";
  setPassphraseVisibility(els.joinPassphraseInput, false);
  setRoomsView("join");
  if (isPassphrase) {
    setTimeout(() => els.joinPassphraseInput.focus(), 40);
  } else {
    clearPinBoxes(els.joinPinRow, true);
  }
}

function closeEnterKeyModal() {
  state.pendingJoinRoom = null;
  setRoomsView("list");
}

async function verifyAndJoinPendingRoom(pinValue) {
  const room = state.pendingJoinRoom;
  if (!room || state.isVerifyingRoom) return;
  const isPassphrase = room.keyMode === "passphrase";
  const key = isPassphrase
    ? els.joinPassphraseInput.value.trim()
    : (pinValue ?? getPinValue(els.joinPinRow)).trim();

  if (isPassphrase ? key.length < 6 || key.length > 32 : key.length !== 4) {
    els.enterKeyError.textContent = isPassphrase
      ? "Enter the room passphrase (at least 6 characters)."
      : "Enter all 4 characters of the room key.";
    els.enterKeyError.classList.remove("hidden");
    return;
  }

  state.isVerifyingRoom = true;
  els.enterKeyError.classList.add("hidden");
  els.submitEnterKeyBtn.disabled = true;
  try {
    const { authVerifier, aesKey } = await deriveRoomSecrets(key, room.roomSalt);
    const res = await fetch("/api/rooms/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomId: room.id, authVerifier, viewerId: state.clientId }),
    });
    const data = await res.json();
    if (!res.ok) {
      els.enterKeyError.textContent = data.error || "Incorrect key.";
      els.enterKeyError.classList.remove("hidden");
      if (isPassphrase) {
        els.joinPassphraseInput.select();
      } else {
        clearPinBoxes(els.joinPinRow, true);
      }
      return;
    }

    const unlocked = { ...room, authVerifier, aesKey };
    state.unlockedRooms.set(room.id, unlocked);
    closeRoomsModal();
    enterPrivateRoom(unlocked);
  } catch {
    els.enterKeyError.textContent = "Connection error while verifying key.";
    els.enterKeyError.classList.remove("hidden");
  } finally {
    state.isVerifyingRoom = false;
    els.submitEnterKeyBtn.disabled = false;
  }
}

function formatIdleTtlLabel(ttlMs, compact = false, fallbackMs = 15 * 60 * 1000) {
  const totalMins = Math.max(1, Math.round((Number(ttlMs) || fallbackMs) / 60000));
  if (totalMins < 60) return compact ? `${totalMins}m` : `${totalMins} min`;
  const hrs = Math.floor(totalMins / 60);
  const rem = totalMins % 60;
  if (compact) {
    return rem === 0 ? `${hrs}h` : `${hrs}h ${rem}m`;
  }
  return rem === 0 ? `${hrs} hr` : `${hrs} hr ${rem} min`;
}

function getCreateTtlConfigs() {
  return {
    idle: {
      stateKey: "createIdleTtlChoice",
      defaultChoice: "15",
      attrSelector: "[data-ttl-choice]",
      datasetKey: "ttlChoice",
      container: els.createIdleTtlDropdown,
      btn: els.idleTtlDropdownBtn,
      labelEl: els.idleTtlLabel,
      menu: els.idleTtlMenu,
      customWrap: els.customIdleTtlWrap,
      customInput: els.customIdleTtlInput,
      errorNoun: "idle auto-delete",
    },
    message: {
      stateKey: "createMessageTtlChoice",
      defaultChoice: "15",
      attrSelector: "[data-msg-ttl-choice]",
      datasetKey: "msgTtlChoice",
      container: els.createMsgTtlDropdown,
      btn: els.msgTtlDropdownBtn,
      labelEl: els.msgTtlLabel,
      menu: els.msgTtlMenu,
      customWrap: els.customMsgTtlWrap,
      customInput: els.customMsgTtlInput,
      errorNoun: "message auto-delete",
    },
  };
}

function getCreateDropdownPairs() {
  const ttlConfigs = getCreateTtlConfigs();
  return [
    {
      container: els.createAccessScopeDropdown,
      menu: els.accessScopeMenu,
      btn: els.accessScopeDropdownBtn,
    },
    {
      container: ttlConfigs.idle.container,
      menu: ttlConfigs.idle.menu,
      btn: ttlConfigs.idle.btn,
    },
    {
      container: ttlConfigs.message.container,
      menu: ttlConfigs.message.menu,
      btn: ttlConfigs.message.btn,
    },
    {
      container: els.createShowTimersDropdown,
      menu: els.showTimersMenu,
      btn: els.showTimersDropdownBtn,
    },
    {
      container: els.createKeyModeDropdown,
      menu: els.keyModeMenu,
      btn: els.keyModeDropdownBtn,
    },
  ];
}

function closeCreateDropdowns(exceptMenu = null) {
  for (const { menu, btn } of getCreateDropdownPairs()) {
    if (menu && menu !== exceptMenu) {
      menu.classList.add("hidden");
      btn?.setAttribute("aria-expanded", "false");
    }
  }
}

function toggleCreateDropdown(menuEl, triggerBtn) {
  if (!menuEl) return;
  const isClosed = menuEl.classList.contains("hidden");
  closeCreateDropdowns(isClosed ? menuEl : null);
  if (isClosed) {
    menuEl.classList.remove("hidden");
    triggerBtn?.setAttribute("aria-expanded", "true");
  } else {
    menuEl.classList.add("hidden");
    triggerBtn?.setAttribute("aria-expanded", "false");
  }
}

function setCreateAccessScope(scope) {
  const cleanScope = scope === "anyone" ? "anyone" : "wifi";
  state.createAccessScope = cleanScope;
  if (els.accessScopeLabel) {
    els.accessScopeLabel.textContent =
      cleanScope === "anyone" ? "Everyone with code" : "Same Wi-Fi";
  }
  els.accessScopeMenu?.querySelectorAll("[data-access-scope]").forEach((btn) => {
    const isActive = btn.dataset.accessScope === cleanScope;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  });
  closeCreateDropdowns();
  els.createRoomError.classList.add("hidden");
}

function getMaxAllowedMessageMinutes() {
  if (state.createIdleTtlChoice !== "custom") {
    const mins = Number(state.createIdleTtlChoice);
    return Number.isInteger(mins) && mins >= 1 ? mins : 15;
  }
  const raw = (els.customIdleTtlInput?.value || "").trim();
  const parsed = Number(raw);
  if (raw && Number.isInteger(parsed) && parsed >= 1 && parsed <= 300) {
    return parsed;
  }
  return 300;
}

function syncMessageTtlBounds(clampSelection = true) {
  const maxMins = getMaxAllowedMessageMinutes();
  els.msgTtlMenu?.querySelectorAll("[data-msg-ttl-choice]").forEach((btn) => {
    const val = btn.dataset.msgTtlChoice;
    if (val === "custom" || val === "room") return;
    const mins = Number(val);
    const allowed = Number.isFinite(mins) && mins <= maxMins;
    btn.classList.toggle("hidden", !allowed);
    btn.disabled = !allowed;
  });

  if (els.customMsgTtlOptionSub) {
    els.customMsgTtlOptionSub.textContent = `1 to ${maxMins} min`;
  }
  if (els.customMsgTtlInput) {
    els.customMsgTtlInput.max = String(maxMins);
    els.customMsgTtlInput.placeholder = `Minutes (1–${maxMins})`;
  }
  if (els.customMsgTtlHint) {
    els.customMsgTtlHint.textContent = `1 to ${maxMins} min (${formatIdleTtlLabel(
      maxMins * 60000
    )} max)`;
  }

  if (!clampSelection) return;

  if (state.createMessageTtlChoice === "room") return;

  if (state.createMessageTtlChoice === "custom") {
    const rawCustom = (els.customMsgTtlInput?.value || "").trim();
    const parsed = Number(rawCustom);
    if (rawCustom && Number.isFinite(parsed) && parsed > maxMins && els.customMsgTtlInput) {
      els.customMsgTtlInput.value = String(maxMins);
    }
    return;
  }

  const curMins = Number(state.createMessageTtlChoice);
  if (!Number.isFinite(curMins) || curMins > maxMins) {
    const bestPreset = [300, 120, 60, 30, 15].find((m) => m <= maxMins);
    if (bestPreset !== undefined) {
      setCreateTtlChoice("message", String(bestPreset));
    } else {
      if (els.customMsgTtlInput) {
        els.customMsgTtlInput.value = String(maxMins);
      }
      setCreateTtlChoice("message", "custom");
    }
  }
}

function setCreateTtlChoice(kind, choice) {
  const cfg = getCreateTtlConfigs()[kind];
  if (!cfg) return;
  const maxAllowed = kind === "message" ? getMaxAllowedMessageMinutes() : 300;
  const allowed =
    kind === "message"
      ? new Set(["15", "30", "60", "120", "300", "custom", "room"])
      : new Set(["15", "30", "60", "120", "300", "custom"]);
  let clean = allowed.has(String(choice)) ? String(choice) : cfg.defaultChoice;
  if (kind === "message" && clean !== "custom" && clean !== "room" && Number(clean) > maxAllowed) {
    const fallbackPreset = [300, 120, 60, 30, 15].find((m) => m <= maxAllowed);
    clean = fallbackPreset !== undefined ? String(fallbackPreset) : "custom";
  }
  state[cfg.stateKey] = clean;
  if (cfg.labelEl) {
    cfg.labelEl.textContent =
      clean === "custom"
        ? "Custom (min)"
        : clean === "room"
        ? "Delete with room"
        : formatIdleTtlLabel(Number(clean) * 60 * 1000);
  }
  cfg.menu?.querySelectorAll(cfg.attrSelector).forEach((btn) => {
    const isActive = btn.dataset[cfg.datasetKey] === clean;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  });
  cfg.customWrap?.classList.toggle("hidden", clean !== "custom");
  if (kind === "idle") {
    syncMessageTtlBounds(clean !== "custom");
  }
  closeCreateDropdowns();
  els.createRoomError.classList.add("hidden");
  repositionActivePopover();
}

function setAdvancedOptionsOpen(open) {
  if (!els.advancedOptionsBtn || !els.advancedOptionsPanel) return;
  const shouldOpen = Boolean(open);
  if (!shouldOpen) {
    closeCreateDropdowns();
  }
  els.advancedOptionsBtn.setAttribute("aria-expanded", String(shouldOpen));
  els.advancedOptionsPanel.classList.toggle("hidden", !shouldOpen);
  repositionActivePopover();
}

function resolveCreateTtlMinutes(kind, maxMinutes = 300) {
  const cfg = getCreateTtlConfigs()[kind];
  const choice = state[cfg.stateKey];
  if (kind === "message" && choice === "room") {
    return 0;
  }
  if (choice !== "custom") {
    return Number(choice);
  }
  const rawCustom = (cfg.customInput?.value || "").trim();
  const parsed = Number(rawCustom);
  if (!rawCustom || !Number.isInteger(parsed) || parsed < 1 || parsed > maxMinutes) {
    els.createRoomError.textContent =
      maxMinutes < 300 && kind === "message"
        ? `Message auto-delete must be 1 to ${maxMinutes} minutes (cannot exceed room timer).`
        : `Custom ${cfg.errorNoun} must be 1 to ${maxMinutes} minutes (max 5 hr).`;
    els.createRoomError.classList.remove("hidden");
    setAdvancedOptionsOpen(true);
    cfg.customInput?.focus();
    return null;
  }
  return parsed;
}

function setCreateShowTimers(show) {
  const clean = Boolean(show);
  state.createShowTimers = clean;
  if (els.showTimersLabel) {
    els.showTimersLabel.textContent = clean ? "Everyone" : "Admin only";
  }
  els.showTimersMenu?.querySelectorAll("[data-show-timers]").forEach((btn) => {
    const active = (btn.dataset.showTimers === "true") === clean;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  els.createRoomError.classList.add("hidden");
}

function setCreateKeyMode(mode) {
  const cleanMode = mode === "passphrase" ? "passphrase" : "pin4";
  state.createKeyMode = cleanMode;
  if (els.keyModeLabel) {
    els.keyModeLabel.textContent = cleanMode === "passphrase" ? "Passphrase (6+)" : "4-Char Key";
  }
  els.keyModeMenu?.querySelectorAll("[data-key-mode]").forEach((btn) => {
    const active = btn.dataset.keyMode === cleanMode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  els.createPinRow.classList.toggle("hidden", cleanMode === "passphrase");
  els.createPassphraseWrap.classList.toggle("hidden", cleanMode !== "passphrase");
  if (cleanMode !== "passphrase") {
    setPassphraseVisibility(els.createPassphraseInput, false);
  }
  els.createRoomError.classList.add("hidden");
  repositionActivePopover();
}

function openCreateRoomModal() {
  if (els.roomsModal.classList.contains("hidden")) {
    openAnchoredPopover(els.roomsModal, els.openPrivateChatsBtn, {
      direction: "up",
      align: "right",
    });
  }
  const suggested = state.profile ? `${state.profile.name}'s Room` : "";
  els.newRoomNameInput.value = suggested;
  els.createPassphraseInput.value = "";
  setPassphraseVisibility(els.createPassphraseInput, false);
  if (els.customIdleTtlInput) els.customIdleTtlInput.value = "";
  if (els.customMsgTtlInput) els.customMsgTtlInput.value = "";
  els.createRoomError.classList.add("hidden");
  els.createRoomError.textContent = "";
  clearPinBoxes(els.createPinRow, false);
  setCreateAccessScope("wifi");
  setCreateTtlChoice("idle", "15");
  setCreateTtlChoice("message", "15");
  setCreateShowTimers(false);
  setAdvancedOptionsOpen(false);
  setCreateKeyMode("pin4");
  setRoomsView("create");
  setTimeout(() => els.newRoomNameInput.focus(), 40);
}

function closeCreateRoomModal() {
  setRoomsView("list");
}

async function handleCreateRoom() {
  const name = els.newRoomNameInput.value.trim();
  const isPassphrase = state.createKeyMode === "passphrase";
  const key = isPassphrase
    ? els.createPassphraseInput.value.trim()
    : getPinValue(els.createPinRow).trim();

  if (name.length < 2) {
    els.createRoomError.textContent = "Room name must be at least 2 characters.";
    els.createRoomError.classList.remove("hidden");
    return;
  }

  const idleTtlMinutes = resolveCreateTtlMinutes("idle");
  if (idleTtlMinutes === null) return;

  const messageTtlMinutes = resolveCreateTtlMinutes("message", idleTtlMinutes);
  if (messageTtlMinutes === null) return;
  if (messageTtlMinutes > 0 && messageTtlMinutes > idleTtlMinutes) {
    setAdvancedOptionsOpen(true);
    els.createRoomError.textContent = `Message auto-delete cannot exceed room idle timer (${formatIdleTtlLabel(
      idleTtlMinutes * 60000
    )}).`;
    els.createRoomError.classList.remove("hidden");
    return;
  }

  if (isPassphrase ? key.length < 6 || key.length > 32 : key.length !== 4) {
    els.createRoomError.textContent = isPassphrase
      ? "Passphrase must be at least 6 characters."
      : "Please set a 4-character room key.";
    els.createRoomError.classList.remove("hidden");
    return;
  }

  els.createRoomError.classList.add("hidden");
  els.submitCreateRoomBtn.disabled = true;

  try {
    const roomSalt = generateSaltHex();
    const { authVerifier, aesKey } = await deriveRoomSecrets(key, roomSalt);
    const avatar = state.profile?.avatar || PRESET_AVATARS[0].id;

    const res = await fetch("/api/rooms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        avatar,
        roomSalt,
        authVerifier,
        creatorToken: state.creatorToken,
        keyMode: state.createKeyMode,
        accessScope: state.createAccessScope,
        idleTtlMs: idleTtlMinutes * 60 * 1000,
        messageTtlMs: messageTtlMinutes * 60 * 1000,
        showTimers: state.createShowTimers,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      els.createRoomError.textContent = data.error || "Could not create room.";
      els.createRoomError.classList.remove("hidden");
      return;
    }

    const unlocked = { ...data.room, authVerifier, aesKey };
    state.unlockedRooms.set(unlocked.id, unlocked);
    state.createdRooms.add(unlocked.id);
    saveCreatedRoomIds(state.createdRooms);
    closeCreateRoomModal();
    closeRoomsModal();
    enterPrivateRoom(unlocked);
    showToast(`Created "${unlocked.name}"`);
  } catch {
    els.createRoomError.textContent = "Network error while creating room.";
    els.createRoomError.classList.remove("hidden");
  } finally {
    els.submitCreateRoomBtn.disabled = false;
  }
}

function enterPrivateRoom(room) {
  flushPendingUnsends();
  cancelActiveUpload();
  hideMentionMenu();
  closeAllPopovers();
  clearReplyBar();
  exitSelectMode(false);
  state.draftMentions.clear();
  state.mode = "private";
  state.activePrivateRoom = room;
  state.kickedMembers = [];
  state.members = [];
  state.knownPeers.clear();
  state.sharedDmKeys.clear();
  state.devices = 1;
  state.dmPeer = null;
  state.dms = [];
  state.messages = [];
  updateBellBadge();
  renderFeed();
  connectSocket();
  if (state.createdRooms.has(room.id)) {
    fetchKickedMembers(room.id);
  }
}

function returnToPublicChat() {
  flushPendingUnsends();
  cancelActiveUpload();
  hideMentionMenu();
  closeAllPopovers();
  clearReplyBar();
  exitSelectMode(false);
  state.draftMentions.clear();
  state.mode = "public";
  state.activePrivateRoom = null;
  state.kickedMembers = [];
  state.members = [];
  state.knownPeers.clear();
  state.sharedDmKeys.clear();
  state.devices = 1;
  state.dmPeer = null;
  state.dms = [];
  state.messages = [];
  updateBellBadge();
  renderFeed();
  connectSocket();
}

/* ==================== Event Wiring ==================== */
els.themeMenuBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  const isOpen = !els.themeDrawer.classList.contains("hidden");
  if (isOpen) {
    els.themeDrawer.classList.add("hidden");
    els.themeMenuBtn.classList.remove("popover-active");
    syncPopoverBackdrop();
  } else {
    closeAllPopovers(els.themeDrawer);
    els.themeDrawer.classList.remove("hidden");
    els.themeMenuBtn.classList.add("popover-active");
    syncPopoverBackdrop();
  }
});

function openInfoModal() {
  closeAllPopovers();
  hideMentionMenu();
  els.infoModal.classList.remove("hidden");
}

function closeInfoModal() {
  els.infoModal.classList.add("hidden");
}

function openWifzySecretsModal() {
  if (!IS_WIFZY || !els.wifzySecretsModal) return;
  closeAllPopovers();
  hideMentionMenu();
  closeInfoModal();
  els.wifzySecretsModal.classList.remove("hidden");
}

function closeWifzySecretsModal() {
  els.wifzySecretsModal?.classList.add("hidden");
}

els.openInfoBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  openInfoModal();
});
els.closeInfoModalBtn.addEventListener("click", closeInfoModal);
els.infoGotItBtn.addEventListener("click", closeInfoModal);
els.infoModal.addEventListener("click", (e) => {
  if (e.target === els.infoModal) closeInfoModal();
});

els.wifzySecretsBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  openWifzySecretsModal();
});
els.closeWifzySecretsModalBtn?.addEventListener("click", closeWifzySecretsModal);
els.wifzySecretsDoneBtn?.addEventListener("click", closeWifzySecretsModal);
els.wifzySecretsModal?.addEventListener("click", (e) => {
  if (e.target === els.wifzySecretsModal) closeWifzySecretsModal();
});
els.secretCmdBtns?.forEach((btn) => {
  btn.addEventListener("click", () => {
    if (!IS_WIFZY) return;
    const cmd = btn.dataset.secretCmd || "";
    if (!cmd) return;
    closeWifzySecretsModal();
    handleWifzyComposerCommand(cmd);
  });
});

document.addEventListener("click", (e) => {
  if (state.openingPopoverTick) return;
  if (!(e.target instanceof Node) || !e.target.isConnected) return;
  if (els.mediaEditorModal && !els.mediaEditorModal.classList.contains("hidden")) return;
  if (els.zipNameModal && !els.zipNameModal.classList.contains("hidden")) return;
  if (els.aiSearchModal && !els.aiSearchModal.classList.contains("hidden")) return;
  if (els.wifzySecretsModal && !els.wifzySecretsModal.classList.contains("hidden")) return;
  if (!els.imageLightbox.classList.contains("hidden")) return;
  if (!els.secretWarningModal.classList.contains("hidden")) return;
  if (!els.infoModal.classList.contains("hidden")) return;

  if (!els.themeDrawer.contains(e.target) && !els.themeMenuBtn.contains(e.target)) {
    els.themeDrawer.classList.add("hidden");
    els.themeMenuBtn.classList.remove("popover-active");
    syncPopoverBackdrop();
  }
  if (!els.membersModal.contains(e.target) && !els.roomStatusPill.contains(e.target)) {
    closeMembersModal();
  }
  if (!els.notificationsModal.contains(e.target) && !els.notificationsBtn.contains(e.target)) {
    closeNotificationsModal();
  }
  if (!els.profileModal.contains(e.target) && !els.profileTriggerBtn.contains(e.target)) {
    if (!els.profileModal.classList.contains("hidden")) {
      state.pendingSend = null;
      closeProfileModal();
    }
  }
  if (!els.roomsModal.contains(e.target) && !els.openPrivateChatsBtn.contains(e.target)) {
    closeRoomsModal();
  } else {
    for (const { container, menu, btn } of getCreateDropdownPairs()) {
      if (container && !container.contains(e.target) && menu && !menu.classList.contains("hidden")) {
        menu.classList.add("hidden");
        btn?.setAttribute("aria-expanded", "false");
      }
    }
  }
  if (!els.mentionMenu.contains(e.target) && e.target !== els.messageInput) {
    hideMentionMenu();
  }
  if (
    els.msgActionMenu &&
    !els.msgActionMenu.contains(e.target) &&
    !e.target.closest?.(".msg-menu-btn")
  ) {
    closeMsgActionMenu();
  }
  if (
    els.attachMenu &&
    !els.attachMenu.contains(e.target) &&
    !els.attachFileBtn?.contains(e.target)
  ) {
    closeAttachMenu();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (els.aiSearchModal && !els.aiSearchModal.classList.contains("hidden")) {
      closeAiSearchModal();
      return;
    }
    if (els.wifzySecretsModal && !els.wifzySecretsModal.classList.contains("hidden")) {
      closeWifzySecretsModal();
      return;
    }
    if (els.zipNameModal && !els.zipNameModal.classList.contains("hidden")) {
      closeZipNameModal(null);
      return;
    }
    if (els.imageLightbox && !els.imageLightbox.classList.contains("hidden")) {
      closeLightbox();
      return;
    }
    if (els.attachMenu && !els.attachMenu.classList.contains("hidden")) {
      closeAttachMenu();
      els.attachFileBtn?.focus();
      return;
    }
    if (els.msgActionMenu && !els.msgActionMenu.classList.contains("hidden")) {
      const btn = state.openMenuTriggerEl;
      closeMsgActionMenu();
      btn?.focus();
      return;
    }
    for (const { menu, btn } of getCreateDropdownPairs()) {
      if (menu && !menu.classList.contains("hidden")) {
        closeCreateDropdowns();
        btn?.focus();
        return;
      }
    }
    if (state.isSelectMode) {
      exitSelectMode();
      return;
    }
    state.pendingSend = null;
    closeInfoModal();
    closeAllPopovers();
    hideMentionMenu();
  }
});

window.addEventListener("resize", () => {
  repositionActivePopover();
  positionMentionMenu();
});

document.querySelectorAll("[data-mode-pref]").forEach((btn) =>
  btn.addEventListener("click", () => applyAppearance({ modePref: btn.dataset.modePref }))
);
document.querySelectorAll(".palette-btn[data-theme]").forEach((btn) =>
  btn.addEventListener("click", () => applyAppearance({ theme: btn.dataset.theme }))
);

els.roomStatusPill.addEventListener("click", (e) => {
  e.stopPropagation();
  if (els.membersModal.classList.contains("hidden")) {
    openMembersModal();
  } else {
    closeMembersModal();
  }
});
els.closeMembersModalBtn.addEventListener("click", closeMembersModal);

els.notificationsBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  if (els.notificationsModal.classList.contains("hidden")) {
    openNotificationsModal();
  } else {
    closeNotificationsModal();
  }
});
els.markAllReadBtn.addEventListener("click", markAllNotificationsRead);
els.clearAllNotifsBtn?.addEventListener("click", clearAllNotifications);
els.enablePushNotifsBtn?.addEventListener("click", requestPushNotifications);
els.closeNotificationsModalBtn.addEventListener("click", closeNotificationsModal);

els.backToPublicBtn.addEventListener("click", () => {
  if (state.dmPeer) {
    closeDmChat();
  } else {
    returnToPublicChat();
  }
});
els.deleteActiveRoomBtn.addEventListener("click", async () => {
  if (!state.activePrivateRoom) return;
  await deleteRoomById(
    state.activePrivateRoom.id,
    state.activePrivateRoom.name,
    els.deleteActiveRoomBtn
  );
});
els.selectAllMsgsBtn?.addEventListener("click", selectAllVisibleMessages);
els.deleteSelectedBtn?.addEventListener("click", () => {
  deleteMessagesForMe(Array.from(state.selectedMsgIds));
});
els.cancelSelectBtn?.addEventListener("click", () => exitSelectMode());
els.profileTriggerBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  if (els.profileModal.classList.contains("hidden")) {
    openProfileModal();
  } else {
    state.pendingSend = null;
    closeProfileModal();
  }
});

// Profile Modal
els.closeProfileModalBtn.addEventListener("click", () => {
  state.pendingSend = null;
  closeProfileModal();
});
els.addCustomAvatarBtn.addEventListener("click", () => els.customAvatarInput.click());
els.customAvatarInput.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  try {
    const res = await mediaEditor.open({ file, mode: "avatar" });
    if (res?.kind === "avatar" && res.dataUrl) {
      state.draftAvatar = res.dataUrl;
      renderAvatarChoices();
    }
  } catch {
    showToast("Could not load that photo.");
  }
});

els.guestProfileBtn.addEventListener("click", async () => {
  let guest = randomGuestProfile();
  for (let i = 0; i < 20 && isNameTakenInRoom(guest.name); i++) {
    guest = randomGuestProfile();
  }
  if (isNameTakenInRoom(guest.name)) {
    guest = { ...guest, name: makeUniqueLocalName(guest.name) };
  }
  els.profileError.classList.add("hidden");
  state.prevValidProfile = state.profile ? { ...state.profile } : null;
  saveProfile(guest, false);
  closeProfileModal();
  showToast(`Signed in as ${guest.name}`);
  await flushPendingSend();
});

els.saveProfileBtn.addEventListener("click", async () => {
  const name = els.profileNameInput.value.trim().slice(0, 24);
  if (!name) {
    els.profileError.textContent = "Enter your name or tap Guest.";
    els.profileError.classList.remove("hidden");
    els.profileNameInput.focus();
    return;
  }
  if (isNameTakenInRoom(name)) {
    els.profileError.textContent = `"${name}" is already used in this room — pick another name.`;
    els.profileError.classList.remove("hidden");
    els.profileNameInput.focus();
    els.profileNameInput.select();
    return;
  }
  els.profileError.classList.add("hidden");
  state.prevValidProfile = state.profile ? { ...state.profile } : null;
  saveProfile(
    {
      name,
      avatar: state.draftAvatar || PRESET_AVATARS[0].id,
      isGuest: false,
    },
    true
  );
  closeProfileModal();
  await flushPendingSend();
});
els.profileNameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") els.saveProfileBtn.click();
});

// Composer & Attachments
els.messageInput.addEventListener("input", () => {
  els.messageInput.style.height = "auto";
  els.messageInput.style.height = `${Math.min(els.messageInput.scrollHeight, 110)}px`;
  updateMentionMenu();
});
els.messageInput.addEventListener("click", updateMentionMenu);
els.messageInput.addEventListener("keydown", (e) => {
  const mentionOpen =
    !els.mentionMenu.classList.contains("hidden") && state.mentionCandidates.length > 0;
  if (mentionOpen) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      state.mentionActiveIdx = (state.mentionActiveIdx + 1) % state.mentionCandidates.length;
      renderMentionMenu();
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      state.mentionActiveIdx =
        (state.mentionActiveIdx - 1 + state.mentionCandidates.length) %
        state.mentionCandidates.length;
      renderMentionMenu();
      return;
    }
    if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
      e.preventDefault();
      selectMentionCandidate(state.mentionCandidates[state.mentionActiveIdx]);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      hideMentionMenu();
      return;
    }
  }
  if (e.key === "Tab") {
    e.preventDefault();
    handleComposerTabKey(e.shiftKey);
    return;
  }
  if (e.key === "Enter" && !e.isComposing) {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      handleSendText();
      return;
    }
    const isMobileLike =
      window.matchMedia?.("(pointer: coarse)")?.matches ||
      /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
    if (!isMobileLike && !e.shiftKey) {
      e.preventDefault();
      handleSendText();
    }
  }
});

function handleComposerTabKey(outdent = false) {
  const input = els.messageInput;
  const val = input.value;
  const start = input.selectionStart ?? val.length;
  const end = input.selectionEnd ?? val.length;

  if (!outdent && !val.slice(start, end).includes("\n")) {
    insertTextIntoComposer("\t");
    return;
  }

  const lineStart = val.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const lineEndIdx = val.indexOf("\n", end);
  const blockEnd = lineEndIdx === -1 ? val.length : lineEndIdx;
  const lines = val.slice(lineStart, blockEnd).split("\n");

  let firstDelta = 0;
  let totalDelta = 0;
  const nextLines = lines.map((line, idx) => {
    if (outdent) {
      let removed = 0;
      if (line.startsWith("\t")) {
        removed = 1;
      } else {
        const spaceMatch = line.match(/^ {1,4}/);
        if (spaceMatch) removed = spaceMatch[0].length;
      }
      if (idx === 0) firstDelta = -removed;
      totalDelta -= removed;
      return line.slice(removed);
    }
    if (idx === 0) firstDelta = 1;
    totalDelta += 1;
    return `\t${line}`;
  });

  const nextVal = (val.slice(0, lineStart) + nextLines.join("\n") + val.slice(blockEnd)).slice(0, 32768);
  input.value = nextVal;
  const nextStart = Math.max(lineStart, start + firstDelta);
  const nextEnd = Math.min(nextVal.length, Math.max(nextStart, end + totalDelta));
  input.focus();
  input.setSelectionRange(nextStart, nextEnd);
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 110)}px`;
  updateMentionMenu();
}
function extractClipboardFile(clipboardData) {
  if (!clipboardData) return null;
  const items = Array.from(clipboardData.items || []);
  const fileItem = items.find((i) => i.kind === "file");
  const fromItem = fileItem?.getAsFile();
  if (fromItem) return fromItem;
  return clipboardData.files?.[0] || null;
}

function insertTextIntoComposer(text) {
  if (!text) return;
  const input = els.messageInput;
  const val = input.value;
  const start = input.selectionStart ?? val.length;
  const end = input.selectionEnd ?? val.length;
  const next = (val.slice(0, start) + text + val.slice(end)).slice(0, 32768);
  input.value = next;
  const cursor = Math.min(start + text.length, next.length);
  input.focus();
  input.setSelectionRange(cursor, cursor);
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 110)}px`;
  updateMentionMenu();
}

function extensionForImageMime(mime) {
  const raw = String(mime || "").split("/")[1]?.split(";")[0]?.toLowerCase() || "png";
  return raw === "jpeg" ? "jpg" : raw;
}

async function handlePasteClipboardClick() {
  if (!window.isSecureContext) {
    showToast("Clipboard reading requires HTTPS — tap Attach instead.");
    return;
  }

  if (navigator.clipboard?.read) {
    try {
      const clipItems = await navigator.clipboard.read();
      for (const clipItem of clipItems) {
        const imgType = clipItem.types.find((t) => t.startsWith("image/"));
        if (imgType) {
          const blob = await clipItem.getType(imgType);
          const ext = extensionForImageMime(imgType);
          const file = new File([blob], `pasted-image-${Date.now()}.${ext}`, { type: imgType });
          await sendFileOrImage(file);
          return;
        }
      }
      for (const clipItem of clipItems) {
        if (clipItem.types.includes("text/plain")) {
          const blob = await clipItem.getType("text/plain");
          const text = await blob.text();
          if (text) {
            insertTextIntoComposer(text);
            return;
          }
        }
      }
      showToast("Clipboard has no image or text.");
      return;
    } catch (err) {
      if (err?.name === "NotAllowedError") {
        showToast("Allow clipboard access in browser settings, or tap Attach.");
        return;
      }
    }
  }

  if (navigator.clipboard?.readText) {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        insertTextIntoComposer(text);
      } else {
        showToast("No text on clipboard — tap Attach for images.");
      }
      return;
    } catch {
      // Fall through to generic guidance
    }
  }

  showToast("Browser blocked clipboard access — tap Attach to upload an image.");
}

els.messageInput.addEventListener("paste", (e) => {
  const file = extractClipboardFile(e.clipboardData);
  if (file) {
    e.preventDefault();
    sendFileOrImage(file);
  }
});

document.addEventListener("paste", (e) => {
  const target = e.target;
  if (
    target === els.messageInput ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target?.isContentEditable
  ) {
    return;
  }
  const file = extractClipboardFile(e.clipboardData);
  if (file) {
    e.preventDefault();
    sendFileOrImage(file);
  }
});

els.pasteClipboardBtn.addEventListener("click", handlePasteClipboardClick);

els.cancelReplyBtn?.addEventListener("click", clearReplyBar);

els.sendBtn.addEventListener("click", handleSendText);
els.uploadPauseBtn.addEventListener("click", () => {
  const ctrl = state.uploadCtrl;
  if (!ctrl || ctrl.cancelled) return;
  if (!ctrl.paused) {
    ctrl.paused = true;
    els.uploadPauseBtn.textContent = "Resume";
    setUploadProgress(true, `Paused · ${ctrl.fileName}`, ctrl.pct);
    ctrl.abortController?.abort();
  } else {
    ctrl.paused = false;
    els.uploadPauseBtn.textContent = "Pause";
    setUploadProgress(true, `Uploading ${ctrl.fileName}…`, ctrl.pct);
    ctrl.resumeResolve?.();
    ctrl.resumeResolve = null;
  }
});
els.uploadCancelBtn.addEventListener("click", () => {
  cancelActiveUpload();
});
els.attachFileBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  const isClosed = els.attachMenu?.classList.contains("hidden");
  if (isClosed) {
    closeAllPopovers();
    els.attachMenu?.classList.remove("hidden");
    els.attachFileBtn.setAttribute("aria-expanded", "true");
  } else {
    closeAttachMenu();
  }
});
els.attachGalleryOpt?.addEventListener("click", () => {
  closeAttachMenu();
  els.mediaUploadInput?.click();
});
els.attachFilesOpt?.addEventListener("click", () => {
  closeAttachMenu();
  els.fileUploadInput?.click();
});
els.attachFolderOpt?.addEventListener("click", () => {
  closeAttachMenu();
  els.folderUploadInput?.click();
});
els.mediaUploadInput?.addEventListener("change", (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = "";
  if (files.length === 0) return;
  handleIncomingBatch(
    files.map((file) => ({ file, path: file.name })),
    { isFolder: false }
  );
});
els.fileUploadInput.addEventListener("change", (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = "";
  if (files.length === 0) return;
  handleIncomingBatch(
    files.map((file) => ({ file, path: file.name })),
    { isFolder: false }
  );
});
els.folderUploadInput?.addEventListener("change", (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = "";
  if (files.length === 0) return;
  const firstRel = files[0].webkitRelativePath || "";
  const folderName = firstRel.includes("/") ? firstRel.split("/")[0] : "";
  handleIncomingBatch(
    files.map((file) => ({ file, path: file.webkitRelativePath || file.name })),
    { isFolder: true, folderName }
  );
});

// Drag & Drop files or folders onto chat feed + smart auto-scroll
els.chatFeed.addEventListener("dragover", (e) => e.preventDefault());
els.chatFeed.addEventListener("drop", async (e) => {
  e.preventDefault();
  try {
    const batch = await extractDroppedBatch(e.dataTransfer);
    if (batch.entries.length > 0 || batch.isFolder) {
      await handleIncomingBatch(batch.entries, batch);
    }
  } catch {
    showToast("Could not read dropped files or folder.");
  }
});
els.chatFeed.addEventListener(
  "scroll",
  () => {
    closeMsgActionMenu();
    const nearBottom = isFeedNearBottom(90);
    if (nearBottom) {
      state.keepPinnedToBottom = true;
      updateScrollBottomBtn();
    } else if (Date.now() > state.autoScrollUntil) {
      state.keepPinnedToBottom = false;
      updateScrollBottomBtn();
    }
  },
  { passive: true }
);
els.scrollBottomBtn.addEventListener("click", () => {
  scrollToBottom(true);
});
window.visualViewport?.addEventListener("resize", () => {
  if (state.keepPinnedToBottom) {
    scrollToBottom(false);
  } else {
    updateScrollBottomBtn();
  }
});
window.addEventListener("storage", (e) => {
  if (e.key !== "wifidrop_profile" || !e.newValue) return;
  try {
    const parsed = JSON.parse(e.newValue);
    if (parsed && typeof parsed.name === "string") {
      state.profile = parsed;
      state.draftAvatar = parsed.avatar || state.draftAvatar;
      renderHeaderProfile();
      syncLoadedMessagesWithPeers();
    }
  } catch {
    // Ignore malformed storage updates
  }
});
window.addEventListener("resize", () => {
  closeMsgActionMenu();
  if (state.keepPinnedToBottom) {
    scrollToBottom(false);
  } else {
    updateScrollBottomBtn();
  }
});

// Private Rooms Popover
els.openPrivateChatsBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  if (els.roomsModal.classList.contains("hidden")) {
    openRoomsModal();
  } else {
    closeRoomsModal();
  }
});
els.closeRoomsModalBtn.addEventListener("click", closeRoomsModal);
els.refreshRoomsBtn.addEventListener("click", fetchActiveRooms);
els.openCreateRoomBtn.addEventListener("click", openCreateRoomModal);
els.roomSearchInput?.addEventListener("input", () => {
  setRoomSearchQuery(els.roomSearchInput.value);
  renderActiveRooms(state.activeRooms);
});
els.roomSearchInput?.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.roomSearchQuery) {
    e.stopPropagation();
    e.preventDefault();
    setRoomSearchQuery("");
    renderActiveRooms(state.activeRooms);
  }
});
els.clearRoomSearchBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  setRoomSearchQuery("");
  renderActiveRooms(state.activeRooms);
  els.roomSearchInput?.focus();
});

// Enter Key Sub-View
els.closeEnterKeyBtn.addEventListener("click", closeRoomsModal);
els.cancelEnterKeyBtn.addEventListener("click", closeEnterKeyModal);
els.submitEnterKeyBtn.addEventListener("click", () => verifyAndJoinPendingRoom());
els.joinPassphraseInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") verifyAndJoinPendingRoom();
});
wirePinBoxes(els.joinPinRow, (val) => verifyAndJoinPendingRoom(val));

// Create Room Sub-View
els.accessScopeDropdownBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleCreateDropdown(els.accessScopeMenu, els.accessScopeDropdownBtn);
});
els.accessScopeMenu?.querySelectorAll("[data-access-scope]").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    setCreateAccessScope(btn.dataset.accessScope);
    els.accessScopeDropdownBtn?.focus();
  });
});
for (const [kind, cfg] of Object.entries(getCreateTtlConfigs())) {
  cfg.btn?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleCreateDropdown(cfg.menu, cfg.btn);
  });
  cfg.menu?.querySelectorAll(cfg.attrSelector).forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const choice = btn.dataset[cfg.datasetKey];
      setCreateTtlChoice(kind, choice);
      if (choice === "custom") {
        setTimeout(() => cfg.customInput?.focus(), 30);
      } else {
        cfg.btn?.focus();
      }
    });
  });
  cfg.customInput?.addEventListener("input", () => {
    els.createRoomError.classList.add("hidden");
    if (kind === "idle") {
      syncMessageTtlBounds(false);
    }
  });
  if (kind === "idle") {
    cfg.customInput?.addEventListener("blur", () => {
      syncMessageTtlBounds(true);
    });
  }
  cfg.customInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      if (kind === "idle") syncMessageTtlBounds(true);
      handleCreateRoom();
    }
  });
}
els.showTimersDropdownBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleCreateDropdown(els.showTimersMenu, els.showTimersDropdownBtn);
});
els.showTimersMenu?.querySelectorAll("[data-show-timers]").forEach((btn) => {
  btn.addEventListener("click", () => {
    setCreateShowTimers(btn.dataset.showTimers === "true");
    closeCreateDropdowns();
    els.showTimersDropdownBtn?.focus();
  });
});
els.keyModeDropdownBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleCreateDropdown(els.keyModeMenu, els.keyModeDropdownBtn);
});
els.keyModeMenu?.querySelectorAll("[data-key-mode]").forEach((btn) => {
  btn.addEventListener("click", () => {
    setCreateKeyMode(btn.dataset.keyMode);
    closeCreateDropdowns();
    if (btn.dataset.keyMode === "passphrase") {
      els.createPassphraseInput.focus();
    } else {
      els.keyModeDropdownBtn?.focus();
    }
  });
});
els.createPassphraseInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") handleCreateRoom();
});
els.advancedOptionsBtn?.addEventListener("click", () => {
  const isClosed = els.advancedOptionsPanel?.classList.contains("hidden");
  setAdvancedOptionsOpen(Boolean(isClosed));
});
document.querySelectorAll("[data-toggle-password]").forEach((btn) => {
  btn.addEventListener("mousedown", (e) => {
    e.preventDefault();
  });
  btn.addEventListener("click", () => {
    const input = document.getElementById(btn.dataset.togglePassword);
    if (!input) return;
    setPassphraseVisibility(input, input.type === "password");
    input.focus();
  });
});
els.closeCreateRoomBtn.addEventListener("click", closeRoomsModal);
els.cancelCreateRoomBtn.addEventListener("click", closeCreateRoomModal);
els.submitCreateRoomBtn.addEventListener("click", handleCreateRoom);
wirePinBoxes(els.createPinRow);

// Secret Warning Modal
els.cancelSecretBtn.addEventListener("click", () => {
  state.pendingSensitivePublic = null;
  els.secretWarningModal.classList.add("hidden");
});
els.postPublicAnywayBtn.addEventListener("click", () => {
  const item = state.pendingSensitivePublic;
  state.pendingSensitivePublic = null;
  els.secretWarningModal.classList.add("hidden");
  if (item) dispatchMessage(item, true);
});
els.secretToPrivateBtn.addEventListener("click", () => {
  const item = state.pendingSensitivePublic;
  state.pendingSensitivePublic = null;
  els.secretWarningModal.classList.add("hidden");
  if (item?.text) els.messageInput.value = item.text;
  openRoomsModal();
});

// Wifzy-only AI Search Launcher (/search)
els.closeAiSearchModalBtn?.addEventListener("click", closeAiSearchModal);
els.cancelAiSearchBtn?.addEventListener("click", closeAiSearchModal);
els.confirmAiSearchBtn?.addEventListener("click", submitAiSearch);
els.aiEngineBtns?.forEach((btn) => {
  btn.addEventListener("click", () => {
    setWifzySearchEngine(btn.dataset.searchEngine);
    els.aiSearchInput?.focus();
  });
});
els.aiSearchInput?.addEventListener("input", autoResizeAiSearchInput);
els.aiSearchInput?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing) {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      submitAiSearch();
      return;
    }
    const isMobileLike =
      window.matchMedia?.("(pointer: coarse)")?.matches ||
      /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
    if (!isMobileLike && !e.shiftKey) {
      e.preventDefault();
      submitAiSearch();
    }
  }
});
els.aiSearchModal?.addEventListener("click", (e) => {
  if (e.target === els.aiSearchModal) closeAiSearchModal();
});

// Custom Zip Name Modal
els.closeZipNameModalBtn?.addEventListener("click", () => closeZipNameModal(null));
els.cancelZipNameBtn?.addEventListener("click", () => closeZipNameModal(null));
els.confirmZipNameBtn?.addEventListener("click", () => {
  const base = pendingZipNamePrompt?.defaultBase || "Wifzy-Batch";
  closeZipNameModal(makeCleanZipName(els.zipNameInput?.value || "", base));
});
els.zipNameInput?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    const base = pendingZipNamePrompt?.defaultBase || "Wifzy-Batch";
    closeZipNameModal(makeCleanZipName(els.zipNameInput?.value || "", base));
  }
});
els.zipNameModal?.addEventListener("click", (e) => {
  if (e.target === els.zipNameModal) closeZipNameModal(null);
});

// Image/Video Lightbox
els.downloadLightboxBtn?.addEventListener("click", downloadActiveLightboxMedia);
els.closeLightboxBtn.addEventListener("click", closeLightbox);
els.imageLightbox.addEventListener("click", (e) => {
  if (e.target === els.imageLightbox) closeLightbox();
});

// Auto-remove messages once their 1-hour TTL expires
setInterval(() => {
  const now = Date.now();
  const activeMsgs = state.messages.filter((m) => !m.expiresAt || m.expiresAt > now);
  const activeDms = state.dms.filter((m) => !m.expiresAt || m.expiresAt > now);
  const changed =
    activeMsgs.length !== state.messages.length || activeDms.length !== state.dms.length;
  if (changed) {
    state.messages = activeMsgs;
    state.dms = activeDms;
    updateBellBadge();
    renderFeed();
  }
}, 20_000);

window.addEventListener("pagehide", () => {
  flushPendingUnsends();
  flushPendingRoomDeletes();
});

// Boot
syncThemeControls();
syncWifzyActiveWorld();
loadSavedProfile();
renderFeed();
connectSocket();
