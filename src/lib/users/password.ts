// LB-COORD-32 — reglas de la contraseña propia (PURO). 72 bytes es el límite de bcrypt.
export const MIN_PASSWORD = 12;

export function validateNewPassword(current: string, next: string, repeat: string): string | null {
    if (next.length < MIN_PASSWORD) return `La contraseña nueva debe tener al menos ${MIN_PASSWORD} caracteres.`;
    if (new TextEncoder().encode(next).length > 72) return "La contraseña nueva es demasiado larga.";
    if (next !== repeat) return "Las contraseñas nuevas no coinciden.";
    if (next === current) return "La contraseña nueva debe ser distinta de la actual.";
    return null;
}
