export const PRESET_AVATARS = [
  {
    id: "preset:fox",
    label: "Fox",
    bg: "#fde68a",
    fg: "#b45309",
    svg: `<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="32" cy="32" r="32" fill="#FEF3C7"/><path d="M16 18L24 27L32 25L40 27L48 18L46 38C46 46 39 51 32 51C25 51 18 46 18 38L16 18Z" fill="#EA580C"/><path d="M22 37C24 44 28 48 32 48C36 48 40 44 42 37C38 35 35 37 32 39C29 37 26 35 22 37Z" fill="#FFFBEB"/><circle cx="26" cy="34" r="2.3" fill="#1F2937"/><circle cx="38" cy="34" r="2.3" fill="#1F2937"/><circle cx="32" cy="41" r="2.5" fill="#1F2937"/></svg>`,
  },
  {
    id: "preset:owl",
    label: "Owl",
    bg: "#d1fae5",
    fg: "#047857",
    svg: `<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="32" cy="32" r="32" fill="#D1FAE5"/><ellipse cx="32" cy="35" rx="16" ry="18" fill="#0F766E"/><circle cx="25" cy="29" r="6" fill="#F0FDFA"/><circle cx="39" cy="29" r="6" fill="#F0FDFA"/><circle cx="25.5" cy="29" r="2.6" fill="#134E4A"/><circle cx="38.5" cy="29" r="2.6" fill="#134E4A"/><path d="M29 35L32 40L35 35H29Z" fill="#F59E0B"/><path d="M24 44C27 42 37 42 40 44" stroke="#99F6E4" stroke-width="2.2" stroke-linecap="round"/></svg>`,
  },
  {
    id: "preset:cat",
    label: "Cat",
    bg: "#e0e7ff",
    fg: "#4338ca",
    svg: `<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="32" cy="32" r="32" fill="#E0E7FF"/><path d="M18 19L26 27H38L46 19L45 40C45 47 39 51 32 51C25 51 19 47 19 40L18 19Z" fill="#4F46E5"/><circle cx="26" cy="34" r="2.4" fill="#EEF2FF"/><circle cx="38" cy="34" r="2.4" fill="#EEF2FF"/><path d="M30 39L32 41L34 39" stroke="#F9A8D4" stroke-width="2.4" stroke-linecap="round"/><path d="M16 36H22M16 40H22M42 36H48M42 40H48" stroke="#C7D2FE" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  },
  {
    id: "preset:panda",
    label: "Panda",
    bg: "#f1f5f9",
    fg: "#334155",
    svg: `<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="32" cy="32" r="32" fill="#E2E8F0"/><circle cx="20" cy="21" r="6" fill="#1E293B"/><circle cx="44" cy="21" r="6" fill="#1E293B"/><circle cx="32" cy="35" r="16" fill="#FFFFFF"/><ellipse cx="25" cy="33" rx="4.2" ry="5" transform="rotate(-15 25 33)" fill="#1E293B"/><ellipse cx="39" cy="33" rx="4.2" ry="5" transform="rotate(15 39 33)" fill="#1E293B"/><circle cx="25.5" cy="32.5" r="1.5" fill="#FFFFFF"/><circle cx="38.5" cy="32.5" r="1.5" fill="#FFFFFF"/><ellipse cx="32" cy="39" rx="2.6" ry="1.8" fill="#1E293B"/></svg>`,
  },
  {
    id: "preset:deer",
    label: "Deer",
    bg: "#ffedd5",
    fg: "#9a3412",
    svg: `<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="32" cy="32" r="32" fill="#FFEDD5"/><path d="M22 22L18 13M22 18L25 14M42 22L46 13M42 18L39 14" stroke="#7C2D12" stroke-width="2.4" stroke-linecap="round"/><ellipse cx="32" cy="36" rx="14" ry="15" fill="#C2410C"/><ellipse cx="32" cy="41" rx="8" ry="7" fill="#FED7AA"/><circle cx="26.5" cy="33" r="2.2" fill="#1F2937"/><circle cx="37.5" cy="33" r="2.2" fill="#1F2937"/><circle cx="32" cy="39" r="2.3" fill="#431407"/></svg>`,
  },
  {
    id: "preset:frog",
    label: "Frog",
    bg: "#dcfce7",
    fg: "#15803d",
    svg: `<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="32" cy="32" r="32" fill="#DCFCE7"/><circle cx="23" cy="24" r="6" fill="#16A34A"/><circle cx="41" cy="24" r="6" fill="#16A34A"/><ellipse cx="32" cy="37" rx="16" ry="13" fill="#22C55E"/><circle cx="23" cy="24" r="3.2" fill="#FFFFFF"/><circle cx="41" cy="24" r="3.2" fill="#FFFFFF"/><circle cx="23.5" cy="24" r="1.6" fill="#14532D"/><circle cx="40.5" cy="24" r="1.6" fill="#14532D"/><path d="M24 39C28 43 36 43 40 39" stroke="#14532D" stroke-width="2.2" stroke-linecap="round"/></svg>`,
  },
];

const SAFE_DATA_IMAGE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

export function renderAvatarInto(container, avatarValue) {
  container.innerHTML = "";
  if (typeof avatarValue === "string" && SAFE_DATA_IMAGE.test(avatarValue)) {
    const img = document.createElement("img");
    img.src = avatarValue;
    img.alt = "Avatar";
    img.className = "avatar-img";
    container.appendChild(img);
    return;
  }

  const preset = PRESET_AVATARS.find((p) => p.id === avatarValue) || PRESET_AVATARS[0];
  container.innerHTML = preset.svg;
}

export function randomGuestProfile() {
  const num = 100 + Math.floor(Math.random() * 900);
  const preset = PRESET_AVATARS[Math.floor(Math.random() * PRESET_AVATARS.length)];
  return {
    name: `Guest${num}`,
    avatar: preset.id,
    isGuest: true,
  };
}

export async function compressImageFile(file, { maxDim = 1100, quality = 0.84, maxLength = 520_000 } = {}) {
  const bitmapUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode image."));
      el.src = bitmapUrl;
    });

    let { width, height } = img;
    const scale = Math.min(1, maxDim / Math.max(width, height));
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, width, height);

    // For square avatars, crop center if requested via maxDim <= 200
    let q = quality;
    let outMime = "image/webp";
    let dataUrl = canvas.toDataURL(outMime, q);
    if (!dataUrl.startsWith("data:image/webp")) {
      outMime = "image/jpeg";
      dataUrl = canvas.toDataURL(outMime, q);
    }

    while (dataUrl.length > maxLength && q > 0.35) {
      q -= 0.12;
      dataUrl = canvas.toDataURL(outMime, q);
    }

    if (dataUrl.length > maxLength) {
      throw new Error("Image is too large even after compression. Try a smaller image.");
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

export async function compressAvatarFile(file) {
  const bitmapUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Invalid image file."));
      el.src = bitmapUrl;
    });

    const attempts = [
      [144, 0.82],
      [128, 0.72],
      [112, 0.62],
      [96, 0.54],
      [80, 0.48],
    ];
    let dataUrl = "";
    for (const [size, quality] of attempts) {
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");

      const minSide = Math.min(img.width, img.height);
      const sx = (img.width - minSide) / 2;
      const sy = (img.height - minSide) / 2;
      ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

      dataUrl = canvas.toDataURL("image/webp", quality);
      if (!dataUrl.startsWith("data:image/webp")) {
        dataUrl = canvas.toDataURL("image/jpeg", quality);
      }
      if (dataUrl.length <= 12000) break;
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}
