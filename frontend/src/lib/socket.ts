import { io } from "socket.io-client";

const SOCKET_URL = String(import.meta.env.VITE_API_URL || "").replace(/\/+$/, "") || "/";

export const socket = io(SOCKET_URL, { autoConnect: false, withCredentials: true });
