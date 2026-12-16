// Optional backend origin for cross-origin deployments (e.g. Render Static Site).
// Empty in local dev so requests stay relative through the Vite proxy.
const API_BASE = String(import.meta.env.VITE_API_URL || "").replace(/\/+$/, "");

function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

// Stable per-tab identifier so same-account sibling tabs receive each other's
// confirmed HTTP save broadcasts while the originating tab ignores its own echo.
export const CLIENT_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

function getAuthHeaders() {
  const token = localStorage.getItem("ignis-token");
  if (!token) return {};
  return { Authorization: `Bearer ${token}` };
}

async function request(path, options) {
  const res = await fetch(apiUrl(path), {
    ...options,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(options?.headers || {}),
    },
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    // Non-JSON responses
  }

  if (!res.ok) {
    const message =
      data?.error || data?.message || `Request failed with status ${res.status}`;
    throw new Error(message);
  }

  return data;
}

export const api = {
  signup: async ({ name, email, password }) =>
    request("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ name, email, password }),
    }),

  login: async ({ email, password }) =>
    request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),

  createRoom: async ({ name }) =>
    request("/api/rooms/create", {
      method: "POST",
      headers: getAuthHeaders(),
      body: JSON.stringify({ name }),
    }),

  joinRoom: async ({ roomId }) =>
    request("/api/rooms/join", {
      method: "POST",
      headers: getAuthHeaders(),
      body: JSON.stringify({ roomId }),
    }),

  getMyRooms: async () =>
    request("/api/rooms/my", {
      method: "GET",
      headers: getAuthHeaders(),
    }),

  getRoomMembers: async ({ roomId }) =>
    request(`/api/rooms/members?roomId=${encodeURIComponent(roomId)}`, {
      method: "GET",
      headers: getAuthHeaders(),
    }),

  updateRoomMemberRole: async ({ roomId, memberUserId, role }) =>
    request("/api/rooms/member-role", {
      method: "POST",
      headers: getAuthHeaders(),
      body: JSON.stringify({ roomId, memberUserId, role }),
    }),

  getFiles: async ({ roomId }) =>
    request(`/api/files?roomId=${encodeURIComponent(roomId)}`, {
      method: "GET",
      headers: getAuthHeaders(),
    }),

  createFile: async ({ name, type, content, language, parentId, roomId }) =>
    request("/api/files/create", {
      method: "POST",
      headers: getAuthHeaders(),
      body: JSON.stringify({
        name,
        type,
        content,
        language,
        parentId,
        roomId,
      }),
    }),

  updateFile: async ({
    fileId,
    name,
    content,
    language,
  }: {
    fileId: string;
    name?: string;
    content?: string;
    language?: string;
  }) =>
    request("/api/files/update", {
      method: "POST",
      headers: {
        ...getAuthHeaders(),
        "X-Ignis-Client-Id": CLIENT_ID,
      },
      body: JSON.stringify({
        fileId,
        name,
        content,
        language,
      }),
    }),

  deleteFile: async ({ fileId }) =>
    request("/api/files/delete", {
      method: "POST",
      headers: getAuthHeaders(),
      body: JSON.stringify({ fileId }),
    }),

  getTerminalStatus: async () =>
    request("/api/terminal/status", {
      method: "GET",
      headers: getAuthHeaders(),
    }),

  executeCode: async ({
    code,
    language,
    stdin,
    fileName,
    roomId,
  }: {
    code: string;
    language: string;
    stdin?: string;
    fileName?: string;
    roomId?: string;
  }) => {
    const res = await fetch(apiUrl("/api/terminal/execute"), {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...getAuthHeaders(),
      },
      body: JSON.stringify({ code, language, stdin, fileName, roomId }),
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      // Non-JSON response
    }
    if (data && typeof data === "object" && "status" in data) {
      return { ...data, httpStatus: res.status };
    }
    if (!res.ok) {
      throw new Error(data?.error || data?.message || `Request failed with status ${res.status}`);
    }
    return data;
  },
};

export { getAuthHeaders };

