// src/lib/auth/permissions.ts
// SEG-03 / H-03 — Matriz de permisos por rol (módulo PURO: sin red, sin cookies, sin Supabase).
//
// ESTADO: VIGENTE. Es la ÚNICA fuente de verdad de permisos: la usan todas las rutas /api privadas
// (requirePermission), las páginas del panel (requirePagePermission) y el menú lateral (can()).
// Políticas previas preservadas: usuarios, tarifas y ajustes de cotización => solo superadmin.
// Recepción conserva todo lo operativo que ya tenía; housekeeping queda en mínimo privilegio.
//
// Principios: denegar por defecto (rol desconocido, nulo o permiso inexistente => false);
// el rol NUNCA viene del navegador: se lee en el servidor (hostal_users) en lib/auth/server.ts.

export const PANEL_ROLES = ["superadmin", "supervisor", "recepcion", "housekeeping"] as const;
export type PanelRole = (typeof PANEL_ROLES)[number];

export function isPanelRole(value: unknown): value is PanelRole {
    return typeof value === "string" && (PANEL_ROLES as readonly string[]).includes(value);
}

const ALL: readonly PanelRole[] = ["superadmin", "supervisor", "recepcion", "housekeeping"];
const FRONT: readonly PanelRole[] = ["superadmin", "supervisor", "recepcion"]; // atención de huéspedes
const ADMIN: readonly PanelRole[] = ["superadmin"];
const SUPERVISION: readonly PanelRole[] = ["superadmin", "supervisor"]; // LB-COORD-32: tarifas y ajustes documentales
const DESK: readonly PanelRole[] = ["superadmin", "recepcion"]; // LB-COORD-32: lo que recepción conserva y el supervisor no tiene
const FLOOR: readonly PanelRole[] = ["superadmin", "supervisor", "recepcion", "housekeeping"]; // solo tareas de limpieza

/** Permiso => roles autorizados (propuesta). */
export const PERMISSIONS = {
    // Lectura
    "dashboard:read": FRONT,
    "calendar:read": FRONT,
    "reservations:read": FRONT,
    "daybook:read": FRONT,
    "guests:read": FRONT,
    "companies:read": FRONT,
    "payments:read": FRONT,
    "quotes:read": FRONT,
    "menus:read": FRONT,
    "meals:read": FRONT,
    "reports:read": FRONT,
    "docs:read": FRONT, // LB-EMP-02A: control documental de salidas y referencias documentales
    "rooms:read": FRONT, // las habitaciones incluyen tarifa, capacidad y disponibilidad comercial
    "ical:read": FRONT, // LB-35: estado de los calendarios iCal (Booking/Airbnb) y alertas de conflicto; sin URL privadas
    "publicrates:read": FRONT, // LB-TAR-01/WEB-67A: tarifa pública por tipo de habitación (recepción la necesita para cargar reservas particulares)
    "housekeeping:read": FLOOR,
    // Creación / modificación
    "reservations:write": FRONT,
    "reservations:send": FRONT, // voucher / confirmación por correo
    "daybook:invoice": FRONT,
    "guests:write": FRONT,
    "companies:write": FRONT,
    "docs:write": FRONT, // LB-EMP-02A: registrar / invalidar referencias documentales (OC, HES, CECO, constancias…)
    "payments:write": FRONT,
    "quotes:write": FRONT,
    "quotes:send": FRONT,
    "menus:write": FRONT,
    "meals:write": FRONT,
    "rooms:status": FRONT, // estado de la habitación (disponible/ocupada/mantenimiento/fuera de servicio) = disponibilidad comercial
    "rooms:write": DESK, // alta/edición completa (código, capacidad, tarifa referencial)
    "companies:discounts": DESK, // LB-COORD-32: descuentos, convenios, crédito y baja de empresas
    "ical:sync": ADMIN, // LB-35: lanzar una sincronización manual. LB-COORD-36: solo superadmin (decisión de José: ni Recepción ni Supervisor la tienen inicialmente; antes era FRONT)
    "housekeeping:write": FLOOR,
    // Eliminación
    "reservations:delete": FRONT,
    "guests:delete": FRONT,
    "payments:delete": FRONT,
    "quotes:delete": FRONT,
    "menus:delete": FRONT,
    "meals:delete": FRONT,
    // Administrativos
    "users:admin": ADMIN,
    "quotes:settings": ADMIN, // ajustes del cotizador (vigencia, modo, condiciones)
    "quotes:rates": SUPERVISION, // LB-COORD-32: tarifas del cotizador, con historial
    "companies:terms": ADMIN, // LB-EMP-01A: condiciones comerciales y documentales por empresa (configuración sensible)
    "docs:adjust": SUPERVISION, // LB-EMP-02A: ajuste justificado de los requisitos documentales de una operación
    "ical:admin": ADMIN, // LB-35: URL privadas de importación/exportación, activar/desactivar calendarios (configuración sensible)
    "publicrates:write": SUPERVISION, // LB-TAR-01/WEB-67A: editar la tarifa pública
    "publicrates:clear": ADMIN, // LB-COORD-32: retirar una tarifa deja el precio libre
    "audit:read": ADMIN,
    // Sesión propia
    "session:me": ALL,
} as const satisfies Record<string, readonly PanelRole[]>;

export type Permission = keyof typeof PERMISSIONS;

/** true solo si el rol es válido y el permiso existe y lo incluye. Todo lo demás se deniega. */
export function can(role: unknown, permission: string): boolean {
    if (!isPanelRole(role)) return false;
    if (!Object.prototype.hasOwnProperty.call(PERMISSIONS, permission)) return false;
    return (PERMISSIONS[permission as Permission] as readonly PanelRole[]).includes(role);
}

// ---------- Páginas del panel y navegación ----------

/** Página => permiso. Lo usan requirePagePermission (servidor) y el menú lateral. */
export const PAGE_PERMISSIONS = {
    "/panel": "dashboard:read",
    "/panel/dashboard": "dashboard:read",
    "/panel/calendario": "calendar:read",
    "/panel/reservas": "reservations:read",
    "/panel/libro-dia": "daybook:read",
    "/panel/huespedes": "guests:read",
    "/panel/registro-huespedes": "guests:read",
    "/panel/empresas": "companies:read",
    "/panel/documentos": "docs:read", // LB-EMP-02A: control documental de salidas
    "/panel/cotizaciones": "quotes:read",
    "/panel/cotizaciones/tarifas": "quotes:rates",
    "/panel/cotizaciones/tarifas-publicas": "publicrates:write",
    "/panel/pagos": "payments:read",
    "/panel/menus": "menus:read",
    "/panel/menus/programar": "menus:write",
    "/panel/reportes": "reports:read",
    "/panel/habitaciones": "rooms:read",
    "/panel/calendarios-externos": "ical:read", // LB-35: sincronización iCal con Booking y Airbnb
    "/panel/housekeeping": "housekeeping:read",
    "/panel/mi-cuenta": "session:me", // LB-COORD-32: cambio de contraseña propia
    "/panel/usuarios": "users:admin",
    "/panel/auditoria": "audit:read",
} as const satisfies Record<string, Permission>;

export type PanelPage = keyof typeof PAGE_PERMISSIONS;

/** Página de inicio de cada rol: siempre una página que ese rol puede ver (evita bucles de redirección). */
export const ROLE_HOME: Record<PanelRole, PanelPage> = {
    superadmin: "/panel",
    supervisor: "/panel",
    recepcion: "/panel",
    housekeeping: "/panel/housekeeping",
};
