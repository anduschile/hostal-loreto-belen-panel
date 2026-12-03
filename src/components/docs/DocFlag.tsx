"use client";
import { createContext, useContext } from "react";

// Entrega al cliente (como dato, no como variable pública) si el control documental está activo en el servidor.
const Ctx = createContext(false);
export const DocFlagProvider = ({ enabled, children }: { enabled: boolean; children: React.ReactNode }) => <Ctx.Provider value={enabled}>{children}</Ctx.Provider>;
export const useDocControlEnabled = () => useContext(Ctx);
