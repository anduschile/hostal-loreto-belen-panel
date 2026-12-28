"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import {
    X,
    Calendar,
    User,
    CreditCard,
    CheckCircle,
    AlertCircle,
    FileText,
    Plus,
    Search,
    Trash2,
    Clock,
    FileDown,
    Mail,
    ExternalLink,
} from "lucide-react";
import { toast } from "sonner";
import { Reservation, Guest, HostalRoom } from "@/types/hostal";
import { differenceInDays, parseISO } from "date-fns";
import CheckoutDocDialog, { parseDocPending, type CheckoutDocInfo } from "@/components/docs/CheckoutDocDialog";
import { updateGuestEmailIfChanged } from "@/lib/guests/email-update";

type Props = {
    isOpen: boolean;
    onClose: () => void;
    onSuccess: () => void;
    reservationToEdit?: Reservation | null;
    initialData?: {
        checkIn?: string;
        checkOut?: string;
        roomId?: number;
    };
    rooms: HostalRoom[];
    guests: Guest[];
    onGuestsUpdate?: (newGuest: Guest) => void;
};

// --- HELPER: Companions Parsing ---
const COMPANION_TAG_START = "[COMPANIONS_JSON]";
const COMPANION_TAG_END = "[/COMPANIONS_JSON]";

type Companion = { name: string; document: string; guest_id?: number };

// --- ICONS ---
const EditIcon = () => (
    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"
        />
    </svg>
);
const PlusIcon = () => (
    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M12 4v16m8-8H4"
        />
    </svg>
);

export default function ReservationFormModal({
    isOpen,
    onClose,
    onSuccess,
    reservationToEdit,
    initialData,
    rooms,
    guests,
    onGuestsUpdate,
}: Props) {
    // --- STATE ---
    const [formRoomId, setFormRoomId] = useState("");
    const [formGuestId, setFormGuestId] = useState("");
    const [formGuestSearch, setFormGuestSearch] = useState("");
    const [formGuestEmail, setFormGuestEmail] = useState("");
    const [formCompanyId, setFormCompanyId] = useState("");

    // NEW: Billing Type & Companies
    const [formBillingType, setFormBillingType] = useState("particular");
    const [companies, setCompanies] = useState<any[]>([]);

    // Company Search
    const [companySearch, setCompanySearch] = useState("");
    const [isCompanyDropdownOpen, setIsCompanyDropdownOpen] = useState(false);

    const [formCheckIn, setFormCheckIn] = useState("");
    const [formCheckOut, setFormCheckOut] = useState("");

    const [formStatus, setFormStatus] = useState("pending");
    const [formTotalPrice, setFormTotalPrice] = useState("");
    const [formNotes, setFormNotes] = useState("");

    // Extra fields
    const [formAdults, setFormAdults] = useState(1);
    const [formChildren, setFormChildren] = useState(0);
    const [formSource, setFormSource] = useState("manual");

    // Invoicing / Payment
    const [formInvoiceStatus, setFormInvoiceStatus] = useState("pending");
    const [formInvoiceNumber, setFormInvoiceNumber] = useState("");
    const [formInvoiceNotes, setFormInvoiceNotes] = useState("");
    const [formPaymentMethod, setFormPaymentMethod] = useState("efectivo");

    // Companions
    const [formCompanions, setFormCompanions] = useState<Companion[]>([]);
    const [newCompName, setNewCompName] = useState("");
    const [newCompDoc, setNewCompDoc] = useState("");
    const [formArrivalTime, setFormArrivalTime] = useState("");
    const [formBreakfastTime, setFormBreakfastTime] = useState("");

    // Guest Quick Create Modal
    const [isGuestModalOpen, setIsGuestModalOpen] = useState(false);
    const [newGuestName, setNewGuestName] = useState("");
    const [newGuestEmail, setNewGuestEmail] = useState("");

    // Delete & submit state
    const [isDeleting, setIsDeleting] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isCreatingGuest, setIsCreatingGuest] = useState(false);
    const [isSendingEmail, setIsSendingEmail] = useState(false);
    // Candado síncrono contra doble clic (el estado de React se actualiza tras el render).
    const submitLockRef = useRef(false);
    // PANEL-55 C: versión (updated_at) de la reserva tal como se cargó en este formulario. Se envía al guardar; si otra persona la cambió, el servidor responde 409.
    const versionRef = useRef<string | null>(null);
    const [staleConflict, setStaleConflict] = useState(false);

    // Solapamiento con otras reservas de la misma habitación: bloquea el guardado (salvo superadmin autorizado)
    type OverlapConflict = {
        id: number;
        code: string | null;
        status: string | null;
        check_in: string;
        check_out: string;
        guest_name: string | null;
    };
    const [overlapConflicts, setOverlapConflicts] = useState<OverlapConflict[]>([]);
    const [isSuperadmin, setIsSuperadmin] = useState(false);
    const [allowOverlap, setAllowOverlap] = useState(false);
    const [showOverlapModal, setShowOverlapModal] = useState(false);
    const lastShownOverlapKeyRef = useRef("");

    // External Referral
    const [formFulfillmentType, setFormFulfillmentType] = useState<"INTERNAL" | "EXTERNAL">("INTERNAL");
    const [formExternalLodgingName, setFormExternalLodgingName] = useState("");
    const [formExternalSaleTotal, setFormExternalSaleTotal] = useState("");
    const [formExternalSupplierCostTotal, setFormExternalSupplierCostTotal] = useState("");
    const [formExternalNotes, setFormExternalNotes] = useState("");

    // LB-TAR-01: tarifa pública (CLP, con IVA) por tipo de habitación, para sugerir el total
    // de una reserva particular directa. Solo informativo en el cliente: el servidor vuelve a
    // calcular y validar el precio al guardar (nunca confía en lo que mande el formulario).
    const [publicRates, setPublicRates] = useState<Record<string, number | null> | null>(null);
    const [priceOverrideReason, setPriceOverrideReason] = useState("");
    // LB-TAR-01 Fase 3B: la excepción se ingresa como tarifa POR NOCHE, nunca como un total de
    // estadía directamente (evita la ambigüedad real observada en testing: reserva #373, $90.000
    // tecleado queriendo decir "por noche" e interpretado como total de 2 noches).
    const [nightlyRateOverrideInput, setNightlyRateOverrideInput] = useState("");

    // --- COMPUTED ---
    const selectedCompanyData = useMemo(() => {
        if (!formCompanyId) return null;
        return companies.find(c => String(c.id) === String(formCompanyId)) || null;
    }, [companies, formCompanyId]);

    const nights = useMemo(() => {
        if (!formCheckIn || !formCheckOut) return 0;
        const diff = differenceInDays(parseISO(formCheckOut), parseISO(formCheckIn));
        return diff > 0 ? diff : 0;
    }, [formCheckIn, formCheckOut]);

    // PANEL-54: al editar, si cambia la duración se avisa que el importe acordado no se recalcula.
    const originalNights = useMemo(() => {
        const r: any = reservationToEdit;
        if (!r?.check_in || !r?.check_out) return null;
        const diff = differenceInDays(parseISO(String(r.check_out).slice(0, 10)), parseISO(String(r.check_in).slice(0, 10)));
        return diff > 0 ? diff : null;
    }, [reservationToEdit]);
    const durationChanged = originalNights !== null && nights > 0 && nights !== originalNights;

    // LB-TAR-01: solo se sugiere tarifa pública para una reserva NUEVA, particular, directa
    // (internal, sin empresa, sin registrar manualmente como canal OTA). No aplica a ediciones
    // (PANEL-54: el importe acordado no se recalcula) ni a convenios ni a Booking/Airbnb.
    const isParticularDirectCreate =
        !reservationToEdit &&
        formFulfillmentType === "INTERNAL" &&
        formBillingType === "particular" &&
        !["booking", "airbnb", "expedia"].includes(formSource);

    // LB-COORD-32: al editar, el total acordado solo lo cambia un superadmin (con motivo). El servidor lo exige igual.
    const storedTotal = reservationToEdit ? Number((reservationToEdit as any).total_price ?? 0) : 0;
    const priceLocked = !!reservationToEdit && !isSuperadmin && storedTotal > 0;
    const editIsParticular = !!reservationToEdit && !(reservationToEdit as any).company_id && !formCompanyId && formFulfillmentType === "INTERNAL"
        && !["booking", "airbnb", "expedia"].includes(formSource);
    const totalOptions = (() => {
        if (!editIsParticular || nights <= 0 || (storedTotal > 0 && (!durationChanged || originalNights === null))) return [] as { label: string; value: number }[];
        const room = rooms.find((r: any) => String(r.id) === String(formRoomId));
        const official = room && publicRates ? publicRates[room.room_type] : null;
        if (storedTotal <= 0) return official ? [{ label: "Tarifa oficial", value: official * nights }] : []; // primer precio
        if (originalNights === null) return [];
        const out = [{ label: "Conservar", value: storedTotal }];
        if (storedTotal % originalNights === 0) out.push({ label: "Tarifa acordada", value: (storedTotal / originalNights) * nights });
        if (official) out.push({ label: "Tarifa oficial", value: official * nights });
        return out;
    })();

    useEffect(() => {
        if (!isOpen || !(isParticularDirectCreate || editIsParticular) || publicRates) return;
        (async () => {
            try {
                const res = await fetch("/api/public-rates");
                const json = await res.json();
                if (json?.ok) {
                    const map: Record<string, number | null> = {};
                    for (const t of Object.keys(json.data.rates)) map[t] = json.data.rates[t]?.nightly_rate_clp ?? null;
                    setPublicRates(map);
                }
            } catch { /* informativo: si falla, el formulario sigue funcionando a mano */ }
        })();
    }, [isOpen, isParticularDirectCreate, editIsParticular, publicRates]);

    // Tarifa por noche: visible apenas se elige la habitación, SIN esperar a que haya fechas.
    const selectedRoomRate = useMemo(() => {
        if (!isParticularDirectCreate || !publicRates || !formRoomId) return null;
        const room = rooms.find((r: any) => String(r.id) === String(formRoomId));
        const rate = room ? publicRates[room.room_type] : null;
        if (!room || !rate) return null;
        return { room_type: room.room_type, nightly_rate_clp: rate };
    }, [isParticularDirectCreate, publicRates, formRoomId, rooms]);

    // Total oficial: solo una vez que también hay fechas (noches > 0).
    const suggestedPublicTotal = useMemo(() => {
        if (!selectedRoomRate || nights <= 0) return null;
        return { ...selectedRoomRate, nights, total_clp: selectedRoomRate.nightly_rate_clp * nights };
    }, [selectedRoomRate, nights]);

    // LB-TAR-01 Fase 3B: la excepción (solo superadmin) se expresa como tarifa POR NOCHE, nunca
    // como total de estadía. Sin una tarifa por noche distinta de la oficial, la tarifa efectiva
    // ES la oficial. El campo Total ya no se edita a mano en este modo: siempre se deriva de
    // tarifa_efectiva × noches, igual para recepción que para superadmin.
    const effectiveNightlyRate = useMemo(() => {
        if (!selectedRoomRate) return null;
        if (!isSuperadmin) return selectedRoomRate.nightly_rate_clp;
        const n = Number(nightlyRateOverrideInput);
        if (nightlyRateOverrideInput.trim() === "" || !Number.isFinite(n) || n <= 0) return selectedRoomRate.nightly_rate_clp;
        return Math.round(n);
    }, [selectedRoomRate, isSuperadmin, nightlyRateOverrideInput]);

    const priceDiffersFromPublicRate =
        selectedRoomRate != null && effectiveNightlyRate != null && effectiveNightlyRate !== selectedRoomRate.nightly_rate_clp;

    const effectiveTotal = useMemo(() => {
        if (effectiveNightlyRate == null || nights <= 0) return null;
        return effectiveNightlyRate * nights;
    }, [effectiveNightlyRate, nights]);

    // Con tarifa pública configurada para el tipo elegido, el campo Total se deriva siempre de
    // tarifa_efectiva × noches: nunca se pisa un valor "ya escrito" porque ya no se escribe a mano.
    useEffect(() => {
        if (isParticularDirectCreate && selectedRoomRate && effectiveTotal != null) {
            setFormTotalPrice(String(effectiveTotal));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isParticularDirectCreate, selectedRoomRate, effectiveTotal]);

    // Aviso de solapamiento: consulta con debounce cuando cambian habitación o fechas.
    // No bloquea el guardado; si la consulta falla, simplemente no se muestra nada.
    useEffect(() => {
        const isoDay = /^\d{4}-\d{2}-\d{2}$/;
        const canCheck =
            isOpen &&
            formFulfillmentType === "INTERNAL" &&
            !!formRoomId &&
            isoDay.test(formCheckIn) &&
            isoDay.test(formCheckOut) &&
            formCheckOut > formCheckIn;
        if (!canCheck) {
            setOverlapConflicts([]);
            return;
        }

        const controller = new AbortController();
        const timer = setTimeout(async () => {
            try {
                const params = new URLSearchParams({
                    room_id: String(formRoomId),
                    check_in: formCheckIn,
                    check_out: formCheckOut,
                });
                const editingId = (reservationToEdit as any)?.id;
                if (editingId) params.set("exclude_id", String(editingId));

                const res = await fetch(`/api/reservations/overlaps?${params.toString()}`, {
                    signal: controller.signal,
                    cache: "no-store",
                });
                if (!res.ok) {
                    setOverlapConflicts([]);
                    return;
                }
                const json = await res.json();
                setOverlapConflicts(json?.ok && Array.isArray(json.data) ? json.data : []);
            } catch (err: any) {
                // Silencioso: si la consulta falla no se muestra nada (el servidor valida igual al guardar).
                if (err?.name !== "AbortError") setOverlapConflicts([]);
            }
        }, 400);

        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [isOpen, formFulfillmentType, formRoomId, formCheckIn, formCheckOut, reservationToEdit]);

    // Rol del usuario (desde /api/me) para ofrecer "Autorizar solapamiento" solo a superadmin.
    // El servidor vuelve a verificar el rol al guardar; esto es solo presentación.
    useEffect(() => {
        if (!isOpen) return;
        let cancelled = false;
        fetch("/api/me", { cache: "no-store" })
            .then((r) => (r.ok ? r.json() : null))
            .then((b) => {
                if (!cancelled) setIsSuperadmin(b?.role === "superadmin");
            })
            .catch(() => {
                if (!cancelled) setIsSuperadmin(false);
            });
        return () => {
            cancelled = true;
        };
    }, [isOpen]);

    // Al abrir el formulario se reinicia la autorización y el pop-up.
    useEffect(() => {
        if (isOpen) {
            setAllowOverlap(false);
            setShowOverlapModal(false);
            lastShownOverlapKeyRef.current = "";
        }
    }, [isOpen, (reservationToEdit as any)?.id]);

    // Pop-up una sola vez por cada conjunto distinto de conflictos (no en cada tecla).
    useEffect(() => {
        if (overlapConflicts.length === 0) return;
        const key = overlapConflicts.map((c) => c.id).sort((a, b) => a - b).join(",");
        if (key !== lastShownOverlapKeyRef.current) {
            lastShownOverlapKeyRef.current = key;
            setAllowOverlap(false); // un conjunto nuevo de conflictos requiere autorizar de nuevo
            setShowOverlapModal(true);
        }
    }, [overlapConflicts]);

    const overlapBlocked = overlapConflicts.length > 0 && !(isSuperadmin && allowOverlap);

    const overlapRoomLabel = useMemo(() => {
        const room = rooms.find((r) => String(r.id) === String(formRoomId));
        const name = (room?.name ?? "").trim();
        if (!name) return "habitación seleccionada";
        return /^hab/i.test(name) ? name : `Habitación ${name}`;
    }, [rooms, formRoomId]);

    const formatDMY = (iso: string) => {
        const [y, m, d] = iso.slice(0, 10).split("-");
        return `${d}/${m}/${y}`;
    };

    const overlapStatusLabel = (s: string | null) => {
        const map: Record<string, string> = {
            pending: "Pendiente",
            confirmed: "Confirmada",
            checked_in: "Check-in",
            rechazada: "Rechazada",
            blocked: "Bloqueada",
        };
        return s ? map[s] ?? s : "sin estado";
    };

    const conflictLines = overlapConflicts.map((c) => (
        <p key={c.id}>
            Atención: la {overlapRoomLabel} ya tiene una reserva del {formatDMY(c.check_in)} al {formatDMY(c.check_out)} ({c.code ?? `#${c.id}`}, {c.guest_name ?? "sin huésped"}, {overlapStatusLabel(c.status)})
        </p>
    ));

    const filteredGuests = useMemo(() => {
        if (!formGuestSearch) return [];
        const lower = formGuestSearch.toLowerCase();
        return guests
            .filter(
                (g) =>
                    g.full_name.toLowerCase().includes(lower) ||
                    (g.document_id && g.document_id.toLowerCase().includes(lower))
            )
            .slice(0, 5);
    }, [guests, formGuestSearch]);

    const filteredCompanies = useMemo(() => {
        let list = companies;
        if (companySearch) {
            const lower = companySearch.toLowerCase();
            list = companies.filter((c) =>
                c.name.toLowerCase().includes(lower) ||
                (c.rut && c.rut.toLowerCase().includes(lower))
            );
        }
        return list.sort((a: any, b: any) => a.name.localeCompare(b.name));
    }, [companies, companySearch]);

    // --- EFFECT: Load Data ---
    useEffect(() => {
        // Fetch companies
        const loadCompanies = async () => {
            const res = await fetch("/api/companies");
            if (res.ok) {
                const data = await res.json();
                // Filter active companies or show all? User requested ALL real companies.
                // We load all of them. The autocomplete will filter by text.
                setCompanies(data);
            }
        };
        loadCompanies();

        if (!isOpen) { versionRef.current = null; return; }

        if (reservationToEdit) {
            const r: any = reservationToEdit;
            // PANEL-55 C: la versión se fija al abrir el formulario con ESTA reserva (no cambia aunque el efecto se vuelva a ejecutar al cargar huéspedes).
            if (versionRef.current === null) versionRef.current = typeof r.updated_at === "string" ? r.updated_at : null;

            setFormRoomId(String(r.room_id));
            setFormGuestId(String(r.guest_id));
            const foundGuest = guests.find((g) => g.id === r.guest_id);
            const guestName =
                foundGuest?.full_name || r.guest?.full_name || "Huésped Previo";
            setFormGuestSearch(guestName);
            setFormGuestEmail(foundGuest?.email || r.guest?.email || "");

            setFormCompanyId(r.company_id ? String(r.company_id) : "");

            // Set initial search name
            if (r.company_id) {
                // Try to find in companies if loaded, otherwise snapshot
                const cId = String(r.company_id);
                const foundC = companies.find(c => String(c.id) === cId);
                setCompanySearch(foundC ? foundC.name : (r.company_name_snapshot || ""));
            } else {
                setCompanySearch("");
            }

            // Set billing type based on explicit field or fall back to company check
            if (r.billing_type) {
                setFormBillingType(r.billing_type);
            } else {
                setFormBillingType(r.company_id ? 'empresa' : 'particular');
            }
            setFormCheckIn(r.check_in);
            setFormCheckOut(r.check_out);
            setFormStatus(r.status); setHistoricalNeeded(false); setHistoricalReason("");
            setFormTotalPrice(String(r.total_price));

            if (r.companions_json && Array.isArray(r.companions_json)) {
                setFormCompanions(r.companions_json);
                setFormNotes(r.notes || "");
            } else {
                const rawNotes: string = r.notes || "";
                const startIdx = rawNotes.indexOf(COMPANION_TAG_START);
                if (startIdx !== -1) {
                    const cleanNotes = rawNotes.substring(0, startIdx).trim();
                    const jsonPart = rawNotes.substring(
                        startIdx + COMPANION_TAG_START.length,
                        rawNotes.indexOf(COMPANION_TAG_END)
                    );
                    try {
                        const parsed = JSON.parse(jsonPart);
                        setFormCompanions(Array.isArray(parsed) ? parsed : []);
                    } catch (e) {
                        console.error("Error parsing companions", e);
                        setFormCompanions([]);
                    }
                    setFormNotes(cleanNotes);
                } else {
                    setFormNotes(rawNotes);
                    setFormCompanions([]);
                }
            }

            setFormAdults(r.adults || 1);
            setFormChildren(r.children || 0);
            setFormSource(r.source || "manual");

            setFormInvoiceStatus(r.invoice_status || "pending");
            setFormInvoiceNumber(r.invoice_number || "");
            setFormInvoiceNotes(r.invoice_notes || "");

            setFormArrivalTime(r.arrival_time || "");
            setFormArrivalTime(r.arrival_time || "");
            setFormBreakfastTime(r.breakfast_time || "");

            // External Referral
            setFormFulfillmentType(r.fulfillment_type || "INTERNAL");
            setFormExternalLodgingName(r.external_lodging_name || "");
            setFormExternalSaleTotal(r.external_sale_total ? String(r.external_sale_total) : "");
            setFormExternalSupplierCostTotal(r.external_supplier_cost_total ? String(r.external_supplier_cost_total) : "");
            setFormExternalNotes(r.external_notes || "");
        } else {
            // NUEVA RESERVA
            setFormRoomId(initialData?.roomId ? String(initialData.roomId) : "");
            setFormCheckIn(
                initialData?.checkIn || new Date().toISOString().split("T")[0]
            );

            if (initialData?.checkOut) {
                setFormCheckOut(initialData.checkOut);
            } else {
                const base = initialData?.checkIn ? new Date(initialData.checkIn) : new Date();
                const next = new Date(base);
                next.setDate(base.getDate() + 1);
                setFormCheckOut(next.toISOString().split("T")[0]);
            }

            setFormGuestId("");
            setFormGuestSearch("");
            setFormGuestEmail("");
            setFormCompanyId("");
            setCompanySearch("");
            setFormStatus("pending"); setHistoricalNeeded(false); setHistoricalReason("");
            setFormTotalPrice("");
            setFormNotes("");
            setFormAdults(1);
            setFormChildren(0);
            setFormSource("manual");
            setFormInvoiceStatus("pending");
            setFormInvoiceNumber("");
            setFormInvoiceNotes("");
            setFormPaymentMethod("efectivo");
            setFormCompanions([]);
            setNewCompName("");
            setNewCompDoc("");
            setCompanionSearchTerm("");
            setSelectedCompanionGuestId(null);
            setFormArrivalTime("");
            setFormArrivalTime("");
            setFormBreakfastTime("");

            // External Default
            setFormFulfillmentType("INTERNAL");
            setFormExternalLodgingName("");
            setFormExternalSaleTotal("");
            setFormExternalSupplierCostTotal("");
            setFormExternalNotes("");
        }

        setIsSubmitting(false);
        setIsDeleting(false);
        setIsCreatingGuest(false);
    }, [reservationToEdit, initialData, guests, isOpen]);

    // --- HANDLERS ---
    const selectGuest = (g: Guest) => {
        setFormGuestId(String(g.id));
        setFormGuestSearch(g.full_name);
        setFormGuestEmail(g.email || "");
    };

    const handleAddCompanion = () => {
        if (!newCompName) return;

        // Validation: Check if titular
        if (selectedCompanionGuestId && String(selectedCompanionGuestId) === formGuestId) {
            toast.error("El titular ya está en la reserva, no puede ser acompañante.");
            return;
        }

        // Validation: Check duplicates
        if (selectedCompanionGuestId) {
            const exists = formCompanions.some(c => c.guest_id === selectedCompanionGuestId);
            if (exists) {
                toast.error("Este huésped ya fue agregado como acompañante.");
                return;
            }
        }

        setFormCompanions([
            ...formCompanions,
            {
                name: newCompName,
                document: newCompDoc,
                guest_id: selectedCompanionGuestId || undefined
            },
        ]);
        setNewCompName("");
        setNewCompDoc("");
        setSelectedCompanionGuestId(null);
        setCompanionSearchTerm(""); // Reset search term
    };

    // --- COMPANION SEARCH STATE ---
    const [companionSearchTerm, setCompanionSearchTerm] = useState("");
    const [companionSearchResults, setCompanionSearchResults] = useState<Guest[]>([]);
    const [isSearchingCompanions, setIsSearchingCompanions] = useState(false);
    const [showCompanionDropdown, setShowCompanionDropdown] = useState(false);
    const [selectedCompanionGuestId, setSelectedCompanionGuestId] = useState<number | null>(null);

    // Debounced search for companions
    useEffect(() => {
        const delayDebounceFn = setTimeout(async () => {
            if (companionSearchTerm.length < 2) {
                setCompanionSearchResults([]);
                setShowCompanionDropdown(false);
                return;
            }

            // Only search if we haven't selected a guest yet (to avoid searching when just displaying selected name)
            // But here we want to allow searching always in the input. 
            // We'll use a flag or just check if it matches exactly? 
            // Simplest: Always search if term changed. 

            setIsSearchingCompanions(true);
            try {
                const res = await fetch(`/api/guests/search?q=${encodeURIComponent(companionSearchTerm)}`);
                const data = await res.json();
                if (data.ok) {
                    setCompanionSearchResults(data.data);
                    setShowCompanionDropdown(true);
                }
            } catch (error) {
                console.error("Error searching companions", error);
            } finally {
                setIsSearchingCompanions(false);
            }
        }, 300);

        return () => clearTimeout(delayDebounceFn);
    }, [companionSearchTerm]);

    const selectCompanionFromSearch = (guest: Guest) => {
        setNewCompName(guest.full_name);
        setNewCompDoc(guest.document_id || "");
        setSelectedCompanionGuestId(guest.id);
        setShowCompanionDropdown(false);
        // We keep the search term as the name so the user sees who they selected
        setCompanionSearchTerm(guest.full_name);
    };

    const removeCompanion = (idx: number) => {
        setFormCompanions(formCompanions.filter((_, i) => i !== idx));
    };

    const handleCreateGuest = async (e: React.MouseEvent) => {
        e.preventDefault();
        if (!newGuestName) {
            toast.error("El nombre del huésped es obligatorio");
            return;
        }

        try {
            setIsCreatingGuest(true);

            const res = await fetch("/api/guests", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    full_name: newGuestName,
                    email: newGuestEmail,
                    is_active: true,
                }),
            });

            const json = await res.json();
            if (!json.ok) {
                throw new Error(json.error || "Error al crear huésped");
            }

            const newGuest = json.data as Guest;
            if (onGuestsUpdate) onGuestsUpdate(newGuest);

            selectGuest(newGuest);
            setIsGuestModalOpen(false);
            setNewGuestName("");
            setNewGuestEmail("");

            toast.success("Huésped creado y seleccionado correctamente");
        } catch (e: any) {
            toast.error(e.message || "No se pudo crear el huésped");
        } finally {
            setIsCreatingGuest(false);
        }
    };

    // --- REFACTORED SUBMIT LOGIC ---

    // Internal function to save the reservation and optionally update guest
    // Returns { ok: boolean, reservationId?: number, error?: string }
    // LB-EMP-02A: revisión documental del check-out (el servidor responde 409 «documentacion_pendiente» si faltan documentos).
    const [docPending, setDocPending] = useState<CheckoutDocInfo | null>(null);
    // LB-EMP: ingreso histórico (estadía ya finalizada creada directamente en «Check-out»). El campo aparece cuando el servidor lo exige
    // (control documental habilitado); con la bandera apagada el servidor nunca lo pide y el formulario no cambia.
    const [historicalNeeded, setHistoricalNeeded] = useState(false);
    const [historicalReason, setHistoricalReason] = useState("");
    const docReviewRef = useRef<{ acknowledged: true; justification: string } | null>(null);

    const handleSaveInternal = async (): Promise<{ ok: boolean, reservationId?: number, data?: any, error?: string }> => {
        // Validation
        if (formFulfillmentType === "INTERNAL") {
            if (!formRoomId) return { ok: false, error: "Debes seleccionar una habitación (Interna)" };
        } else {
            // EXTERNAL
            if (!formExternalLodgingName) return { ok: false, error: "Debes ingresar el nombre del Hostal Externo" };
            if (!formExternalSaleTotal) return { ok: false, error: "Debes ingresar el total de venta (cobro a cliente)" };
            if (!formExternalSupplierCostTotal) return { ok: false, error: "Debes ingresar el costo del proveedor" };
        }

        if (!formGuestId) return { ok: false, error: "Debes seleccionar un huésped" };
        if (formCheckOut <= formCheckIn) return { ok: false, error: "La fecha de salida debe ser posterior a la de entrada" };

        let notesToSend = formNotes || "";
        if (formPaymentMethod && formPaymentMethod !== "efectivo") {
            const paymentNote = `[Pago: ${formPaymentMethod}]`;
            if (!notesToSend) notesToSend = paymentNote;
            else if (!notesToSend.includes("Pago:")) notesToSend += `\n${paymentNote}`;
        }

        const payload: any = {
            room_id: formFulfillmentType === "INTERNAL" ? Number(formRoomId) : null, // Nullable if external
            guest_id: Number(formGuestId),
            company_id: formCompanyId ? Number(formCompanyId) : null,
            check_in: formCheckIn,
            check_out: formCheckOut,
            status: formStatus,
            total_price: Number(formTotalPrice) || 0,
            // LB-TAR-01 Fase 3B: la excepción se manda como tarifa POR NOCHE, nunca como total;
            // el servidor recalcula el total él mismo (nunca confía en el de arriba). Solo tiene
            // efecto si el servidor detecta una diferencia real con la tarifa pública oficial Y
            // quien guarda es superadmin; de lo contrario se ignora por completo.
            ...(isParticularDirectCreate && priceDiffersFromPublicRate && priceOverrideReason.trim() && effectiveNightlyRate != null
                ? { price_override_reason: priceOverrideReason.trim(), price_override_nightly_rate_clp: effectiveNightlyRate }
                : {}),
            ...(reservationToEdit && isSuperadmin && Number(formTotalPrice) !== storedTotal && priceOverrideReason.trim()
                ? { price_override_reason: priceOverrideReason.trim() }
                : {}),
            notes: notesToSend || null,
            companions_json: formCompanions.length > 0 ? formCompanions : null,
            ...(!reservationToEdit && formStatus === "checked_out" && historicalReason.trim() ? { historical_entry: { reason: historicalReason.trim() } } : {}),
            invoice_status: formInvoiceStatus,
            invoice_number: formInvoiceNumber || null,
            invoice_notes: formInvoiceNotes || null,
            adults: Number(formAdults),
            children: Number(formChildren),
            source: formSource,
            arrival_time: formArrivalTime || null,
            breakfast_time: formBreakfastTime || null,

            // Snapshots
            company_name_snapshot: selectedCompanyData?.name || null,
            billing_type: formBillingType,
            discount_type_snapshot: selectedCompanyData?.discount_type || null,
            company_name_snapshot: selectedCompanyData?.name || null,
            billing_type: formBillingType,
            discount_type_snapshot: selectedCompanyData?.discount_type || null,
            discount_value_snapshot: selectedCompanyData?.discount_value || null,

            // External Referral
            fulfillment_type: formFulfillmentType,
            // Solo si un superadmin lo autorizó; el servidor lo vuelve a verificar con su propio rol.
            allow_overlap: isSuperadmin && allowOverlap ? true : undefined,
            external_lodging_name: formFulfillmentType === "EXTERNAL" ? formExternalLodgingName : undefined,
            external_sale_total: formFulfillmentType === "EXTERNAL" ? Number(formExternalSaleTotal) : undefined,
            external_supplier_cost_total: formFulfillmentType === "EXTERNAL" ? Number(formExternalSupplierCostTotal) : undefined,
            external_notes: formFulfillmentType === "EXTERNAL" ? (formExternalNotes || undefined) : undefined,
        };

        const rAny: any = reservationToEdit;
        if (
            formInvoiceStatus === "invoiced" &&
            (!reservationToEdit || !rAny.invoice_date)
        ) {
            payload.invoice_date = new Date().toISOString().split("T")[0];
        }

        try {
            // STEP 1: Update Guest Email if changed. Si falla, NO se continúa: el voucher se envía al correo
            // persistido del huésped, así que no puede guardarse/enviarse con un destinatario distinto al mostrado.
            if (formGuestId) {
                const currentGuest = guests.find(g => String(g.id) === formGuestId);
                const emailRes = await updateGuestEmailIfChanged(
                    Number(formGuestId), formGuestEmail, currentGuest?.email, !!currentGuest
                );
                if ("error" in emailRes) return { ok: false, error: emailRes.error };
            }

            // STEP 2: Save Reservation
            let res: Response;
            if (reservationToEdit) {
                res = await fetch("/api/reservations", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ id: rAny.id, ...payload, expected_updated_at: versionRef.current, ...(docReviewRef.current ? { doc_review: docReviewRef.current } : {}) }),
                });
                docReviewRef.current = null;
            } else {
                res = await fetch("/api/reservations", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payload),
                });
            }

            const data = await res.json();
            if (!reservationToEdit && res.status === 409 && (data?.code === "checkout_directo_no_permitido" || data?.code === "historico_fecha_invalida")) {
                if (data.code === "checkout_directo_no_permitido") setHistoricalNeeded(true);
                return { ok: false, error: data.message || data.error };
            }
            const pendingDocs = reservationToEdit ? parseDocPending(Number(rAny.id), res.status, data) : null;
            if (pendingDocs) {
                setDocPending(pendingDocs);
                return { ok: false, error: "documentacion_pendiente" };
            }
            if (reservationToEdit && res.status === 409 && data?.code === "reservation_version_conflict") {
                // Otra persona modificó la reserva: NO se escribió nada y los datos ingresados siguen en el formulario (se avisa abajo, sin cerrar).
                setStaleConflict(true);
                return { ok: false, error: "reserva_modificada" };
            }
            if (res.status === 409 && data?.error === "habitacion_ocupada") {
                // Cambió algo entre la consulta y el guardado: se muestra el mismo pop-up y el formulario sigue abierto.
                const list = Array.isArray(data.conflicts) ? data.conflicts : [];
                setOverlapConflicts(list);
                lastShownOverlapKeyRef.current = list.map((c: any) => c.id).sort((a: number, b: number) => a - b).join(",");
                setAllowOverlap(false);
                setShowOverlapModal(true);
                return { ok: false, error: "habitacion_ocupada" };
            }
            if (!data.ok) {
                return { ok: false, error: data.error || "Error al guardar la reserva" };
            }

            // In new reservation, data.data might be the object or ID. Adjust based on API.
            // Assuming data.data is the reservation object with an ID.
            const savedId = reservationToEdit ? rAny.id : (data.data?.id || data.id); // Adjust based on your API response structure
            if (reservationToEdit && typeof data.data?.updated_at === "string") { versionRef.current = data.data.updated_at; setStaleConflict(false); }

            // PANEL-54: cambió la duración de la estancia: el importe acordado NO se recalcula; se avisa para que se revise.
            if (data?.warning === "duration_changed") toast.warning("La duración de la estancia cambió. El importe acordado no se recalculó automáticamente: revíselo.", { duration: 15000 });
            if (data?.doc_verification) toast.warning(data.doc_verification === "pendiente" ? "La documentación del check-out NO pudo comprobarse (fallo técnico). Quedó como «verificación pendiente» en el dashboard." : "La documentación del check-out NO pudo comprobarse ni dejarse registrada como pendiente. Avise a soporte y revise los documentos de esta reserva.", { duration: 15000 });
            return { ok: true, reservationId: Number(savedId), data: data };

        } catch (error: any) {
            return { ok: false, error: error.message || "Error al procesar solicitud" };
        }
    };

    const handleSubmit = async (e?: React.FormEvent) => {
        if (e) e.preventDefault();
        if (submitLockRef.current) return;
        if (overlapBlocked) {
            setShowOverlapModal(true);
            return;
        }
        submitLockRef.current = true;

        const toastId = toast.loading(
            reservationToEdit ? "Guardando cambios..." : "Creando reserva..."
        );
        setIsSubmitting(true);

        let result: Awaited<ReturnType<typeof handleSaveInternal>>;
        try {
            result = await handleSaveInternal();
        } catch (err: any) {
            result = { ok: false, error: err?.message || "Error al guardar la reserva" };
        }

        if (!result.ok) {
            if (result.error === "habitacion_ocupada" || result.error === "documentacion_pendiente" || result.error === "reserva_modificada") toast.dismiss(toastId);
            else toast.error(result.error, { id: toastId });
            setIsSubmitting(false);
            submitLockRef.current = false;
            return;
        }

        toast.success(
            reservationToEdit
                ? "Reserva actualizada correctamente"
                : "Reserva creada correctamente",
            { id: toastId }
        );

        onSuccess();
        onClose();
        setIsSubmitting(false);
        submitLockRef.current = false;
    };

    const handleSaveAndSendVoucher = async () => {
        if (submitLockRef.current) return;
        if (overlapBlocked) {
            setShowOverlapModal(true);
            return;
        }

        // Validar email
        if (!formGuestEmail || !formGuestEmail.trim()) {
            toast.error("Para enviar el voucher, debe ingresar un correo electrónico del huésped.");
            return;
        }

        submitLockRef.current = true;
        const toastId = toast.loading("Guardando y enviando voucher...");
        setIsSubmitting(true);

        // 1. Guardar
        let result: Awaited<ReturnType<typeof handleSaveInternal>>;
        try {
            result = await handleSaveInternal();
        } catch (err: any) {
            result = { ok: false, error: err?.message || "Error al guardar la reserva" };
        }
        if (!result.ok) {
            if (result.error === "habitacion_ocupada" || result.error === "reserva_modificada") toast.dismiss(toastId);
            else toast.error(result.error, { id: toastId });
            setIsSubmitting(false);
            submitLockRef.current = false;
            return;
        }

        const rId = result.reservationId;
        if (!rId) {
            toast.error("Error: No se obtuvo ID de reserva", { id: toastId });
            setIsSubmitting(false);
            submitLockRef.current = false;
            return;
        }

        // 2. Enviar Voucher
        try {
            // Notificamos guardado OK, ahora enviamos
            toast.loading("Reserva guardada. Enviando correo...", { id: toastId });

            const resCheckVar = await fetch(`/api/reservations/${rId}/send-voucher`, {
                method: "POST",
            });
            const dataEmail = await resCheckVar.json();

            if (!resCheckVar.ok || !dataEmail.ok) {
                throw new Error(dataEmail.error || "Error al enviar correo");
            }

            toast.success(`Reserva guardada y voucher enviado a ${formGuestEmail}`, { id: toastId });
            onSuccess();
            onClose();

        } catch (error: any) {
            toast.error(`Reserva guardada, pero falló el envío: ${error.message}`, { id: toastId });
            // Aun así cerramos porque se guardó
            onSuccess();
            onClose();
        } finally {
            setIsSubmitting(false);
            submitLockRef.current = false;
        }
    };




    const handleDelete = async () => {
        if (!reservationToEdit) return;

        const rAny: any = reservationToEdit;
        const ok = window.confirm(
            `¿Seguro que deseas eliminar la reserva #${rAny.id}? Esta acción no se puede deshacer.`
        );
        if (!ok) return;

        const toastId = toast.loading("Eliminando reserva...");

        try {
            setIsDeleting(true);
            const res = await fetch(`/api/reservations?id=${rAny.id}`, {
                method: "DELETE",
            });
            const json = await res.json();
            if (!json.ok) throw new Error(json.error || "Error al eliminar");

            toast.success("Reserva eliminada correctamente", { id: toastId });
            onSuccess();
            onClose();
        } catch (e: any) {
            toast.error(e.message || "Error al eliminar la reserva", { id: toastId });
        } finally {
            setIsDeleting(false);
        }
    };

    const handleDownloadPdf = () => {
        if (!reservationToEdit) return;
        const r: any = reservationToEdit;
        const url = `/api/reservations/${r.id}/voucher`;
        window.open(url, "_blank");
        toast.info("Descarga iniciada...");
    };

    const handleSendEmail = async () => {
        if (!reservationToEdit) return;
        const r: any = reservationToEdit;

        // Check for email availability in current guests list first or rely on backend validation
        // We do a quick check if possible, but backend validation is safer
        const guestId = Number(formGuestId);
        const guest = guests.find(g => g.id === guestId);
        if (!guest?.email) {
            toast.error("El huésped seleccionado no tiene un correo registrado. Edítelo para agregar un email.");
            return;
        }

        if (!confirm(`¿Enviar comprobante al correo ${guest.email}?`)) return;

        const toastId = toast.loading("Enviando comprobante...");
        setIsSendingEmail(true);

        try {
            const res = await fetch(`/api/reservations/${r.id}/send-voucher`, { method: "POST" });
            const data = await res.json();

            if (!res.ok || !data.ok) {
                throw new Error(data.error || "Error enviando correo");
            }

            toast.success(`Comprobante enviado a ${guest.email}`, { id: toastId });
        } catch (error: any) {
            toast.error(error.message || "Error al enviar correo", { id: toastId });
        } finally {
            setIsSendingEmail(false);
        }
    };

    if (!isOpen) return null;

    // --- RENDER ---
    return (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50 backdrop-blur-sm">
            <div className="bg-white rounded-xl shadow-2xl w-full max-w-5xl max-h-[95vh] overflow-y-auto flex flex-col">
                {/* HEADER */}
                <div className="px-6 py-4 border-b flex justify-between items-center bg-gray-50 rounded-t-xl">
                    <div>
                        <h3 className="text-xl font-bold text-gray-800 flex items-center gap-2">
                            {reservationToEdit ? <EditIcon /> : <PlusIcon />}
                            {reservationToEdit ? "Editar Reserva" : "Nueva Reserva"}
                        </h3>
                        {reservationToEdit && (reservationToEdit as { code?: string | null }).code && (
                            <p className="text-sm font-mono text-gray-600" data-testid="reserva-detalle-codigo">
                                Código: {(reservationToEdit as { code?: string | null }).code}
                            </p>
                        )}
                        <p className="text-sm text-gray-500">
                            Complete los datos solicitados
                        </p>
                    </div>
                    <button
                        onClick={onClose}
                        className="p-2 hover:bg-gray-200 rounded-full transition-colors"
                        type="button"
                        disabled={isSubmitting || isDeleting}
                    >
                        <X size={20} className="text-gray-500" />
                    </button>
                </div>

                {staleConflict && (
                    <div role="alert" data-testid="reservation-stale-conflict" className="mx-6 mt-4 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-900">
                        <p className="font-bold">La reserva fue modificada por otra persona</p>
                        <p className="mt-1">Alguien cambió esta reserva después de que usted abrió el formulario. <b>Sus cambios NO se guardaron</b> y no se sobrescribió nada. Los datos que ingresó siguen en pantalla para que pueda copiarlos; para continuar debe actualizar los datos de la reserva.</p>
                        <div className="mt-3 flex flex-wrap gap-2">
                            <button
                                type="button"
                                data-testid="reservation-stale-reload"
                                className="rounded-lg bg-red-700 px-3 py-2 font-semibold text-white hover:bg-red-800"
                                onClick={() => {
                                    if (window.confirm("Se cerrará el formulario y se descartarán los cambios que ingresó. ¿Actualizar los datos de la reserva?")) { setStaleConflict(false); onSuccess(); onClose(); }
                                }}
                            >Descartar mis cambios y actualizar</button>
                            <button type="button" className="rounded-lg border border-red-300 bg-white px-3 py-2 font-medium text-red-900 hover:bg-red-100" onClick={() => setStaleConflict(false)}>Seguir viendo mis datos</button>
                        </div>
                    </div>
                )}
                <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto">
                    <div className="p-6 grid grid-cols-1 lg:grid-cols-12 gap-8">
                        {/* LEFT COLUMN */}
                        <div className="lg:col-span-8 space-y-8">
                            {/* 1. ESTADÍA Y HABITACIÓN (con selector de Cumplimiento) */}
                            <section>
                                <div className="flex items-center justify-between mb-4 border-b pb-2">
                                    <h4 className="flex items-center gap-2 text-sm font-bold text-blue-600 uppercase tracking-wider">
                                        <Calendar size={16} /> Estadía y Habitación
                                    </h4>

                                    {/* SELECTOR DE CUMPLIMIENTO */}
                                    <div className="flex bg-gray-100 p-1 rounded-lg">
                                        <button
                                            type="button"
                                            onClick={() => setFormFulfillmentType("INTERNAL")}
                                            className={`px-3 py-1 text-xs font-bold rounded-md transition-colors ${formFulfillmentType === "INTERNAL"
                                                ? "bg-white text-blue-600 shadow-sm"
                                                : "text-gray-500 hover:text-gray-700"
                                                }`}
                                        >
                                            Interno
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setFormFulfillmentType("EXTERNAL")}
                                            className={`px-3 py-1 text-xs font-bold rounded-md transition-colors ${formFulfillmentType === "EXTERNAL"
                                                ? "bg-white text-orange-600 shadow-sm"
                                                : "text-gray-500 hover:text-gray-700"
                                                }`}
                                        >
                                            Derivación
                                        </button>
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                    <div className="grid grid-cols-2 gap-4">
                                        <div>
                                            <label className="block text-sm font-medium mb-1 text-gray-700">
                                                Check In *
                                            </label>
                                            <input
                                                type="date"
                                                required
                                                value={formCheckIn}
                                                onChange={(e) => setFormCheckIn(e.target.value)}
                                                className="w-full border-gray-300 rounded-lg shadow-sm focus:ring-blue-500 focus:border-blue-500 border p-2.5"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-sm font-medium mb-1 text-gray-700">
                                                Check Out *
                                            </label>
                                            <input
                                                type="date"
                                                required
                                                value={formCheckOut}
                                                onChange={(e) => setFormCheckOut(e.target.value)}
                                                className="w-full border-gray-300 rounded-lg shadow-sm focus:ring-blue-500 focus:border-blue-500 border p-2.5"
                                            />
                                        </div>
                                    </div>

                                    {/* CONDITIONAL: Room vs External Info */}
                                    <div>
                                        {formFulfillmentType === "INTERNAL" ? (
                                            <>
                                                <label className="block text-sm font-medium mb-1 text-gray-700">
                                                    Habitación *
                                                </label>
                                                <select
                                                    value={formRoomId}
                                                    onChange={(e) => setFormRoomId(e.target.value)}
                                                    className="w-full border-gray-300 rounded-lg shadow-sm focus:ring-blue-500 focus:border-blue-500 border p-2.5 bg-white"
                                                    required
                                                >
                                                    <option value="">-- Seleccionar --</option>
                                                    {rooms.map((r) => (
                                                        <option key={r.id} value={r.id}>
                                                            {r.name} - {r.room_type} (Cap: {r.capacity_adults}{r.capacity_children > 0 ? `+${r.capacity_children}` : ""})
                                                        </option>
                                                    ))}
                                                </select>
                                                {isParticularDirectCreate && selectedRoomRate && (
                                                    <p className="mt-1 text-xs text-slate-500">
                                                        Tarifa pública ({selectedRoomRate.room_type}): ${selectedRoomRate.nightly_rate_clp.toLocaleString("es-CL")} por noche (con IVA). El total se calcula al completar las fechas.
                                                    </p>
                                                )}
                                                {isParticularDirectCreate && publicRates && formRoomId && !selectedRoomRate && (
                                                    <p className="mt-1 text-xs text-amber-600">Sin tarifa pública configurada para este tipo de habitación.</p>
                                                )}
                                            </>
                                        ) : (
                                            <>
                                                <label className="block text-sm font-medium mb-1 text-orange-700">
                                                    Hostal / Proveedor Externo *
                                                </label>
                                                <div className="relative">
                                                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                                                        <ExternalLink size={14} className="text-orange-500" />
                                                    </div>
                                                    <input
                                                        type="text"
                                                        value={formExternalLodgingName}
                                                        onChange={(e) => setFormExternalLodgingName(e.target.value)}
                                                        className="w-full border-orange-200 rounded-lg shadow-sm focus:ring-orange-500 focus:border-orange-500 border p-2.5 pl-9 bg-orange-50"
                                                        placeholder="Nombre del Hostal"
                                                    />
                                                </div>
                                            </>
                                        )}
                                    </div>

                                    {/* SOLAPAMIENTO: aviso rojo justo bajo fechas y habitación */}
                                    {overlapConflicts.length > 0 && (
                                        <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800 space-y-1" role="alert">
                                            <p className="font-semibold">Habitación ocupada</p>
                                            {conflictLines}
                                        </div>
                                    )}
                                    {overlapConflicts.length > 0 && isSuperadmin && allowOverlap && (
                                        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 flex items-start justify-between gap-3">
                                            <div>
                                                <p className="font-semibold">Solapamiento autorizado</p>
                                                <p>La reserva se guardará dejando constancia en las notas.</p>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => setAllowOverlap(false)}
                                                className="shrink-0 underline font-medium"
                                            >
                                                Desactivar
                                            </button>
                                        </div>
                                    )}
                                </div>
                                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mt-4">
                                    <div>
                                        <label className="block text-sm font-medium mb-1 text-gray-700">
                                            Adultos
                                        </label>
                                        <input
                                            type="number"
                                            min="1"
                                            value={formAdults}
                                            onChange={(e) => setFormAdults(Number(e.target.value))}
                                            className="w-full border p-2.5 rounded-lg"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium mb-1 text-gray-700">
                                            Niños
                                        </label>
                                        <input
                                            type="number"
                                            min="0"
                                            value={formChildren}
                                            onChange={(e) => setFormChildren(Number(e.target.value))}
                                            className="w-full border p-2.5 rounded-lg"
                                        />
                                    </div>
                                    <div className="col-span-2 flex items-center justify-end">
                                        <span className="text-sm font-bold text-blue-600 bg-blue-50 px-3 py-1 rounded-full">
                                            {nights} Noches
                                        </span>
                                        {durationChanged && (
                                            <span className="ml-2 text-xs text-amber-700" data-testid="duration-changed-warning">
                                                Cambió la duración ({originalNights} → {nights}). El importe acordado no se recalcula: revíselo.
                                            </span>
                                        )}
                                    </div>
                                </div>

                                {/* EXTERNAL FINANCIALS */}
                                {formFulfillmentType === "EXTERNAL" && (
                                    <div className="mt-4 p-4 bg-orange-50 rounded-lg border border-orange-100">
                                        <h5 className="text-xs font-bold text-orange-700 uppercase mb-3 flex items-center gap-2">
                                            <CreditCard size={14} /> Datos Financieros de Derivación
                                        </h5>
                                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                            <div>
                                                <label className="block text-xs font-bold mb-1 text-gray-700">
                                                    Total Venta (A Cobrar) *
                                                </label>
                                                <div className="relative">
                                                    <span className="absolute left-3 top-2.5 text-gray-500">$</span>
                                                    <input
                                                        type="number"
                                                        value={formExternalSaleTotal}
                                                        onChange={(e) => setFormExternalSaleTotal(e.target.value)}
                                                        className="w-full border p-2 pl-6 rounded text-sm font-bold text-gray-800"
                                                        placeholder="0"
                                                    />
                                                </div>
                                                <p className="text-[10px] text-gray-500 mt-1">Se factura al cliente</p>
                                            </div>
                                            <div>
                                                <label className="block text-xs font-bold mb-1 text-gray-700">
                                                    Total Costo (A Pagar) *
                                                </label>
                                                <div className="relative">
                                                    <span className="absolute left-3 top-2.5 text-gray-500">$</span>
                                                    <input
                                                        type="number"
                                                        value={formExternalSupplierCostTotal}
                                                        onChange={(e) => setFormExternalSupplierCostTotal(e.target.value)}
                                                        className="w-full border p-2 pl-6 rounded text-sm text-gray-600"
                                                        placeholder="0"
                                                    />
                                                </div>
                                                <p className="text-[10px] text-gray-500 mt-1">Se paga al proveedor</p>
                                            </div>
                                            <div>
                                                <label className="block text-xs font-medium mb-1 text-gray-700">
                                                    Notas Derivación
                                                </label>
                                                <input
                                                    type="text"
                                                    value={formExternalNotes}
                                                    onChange={(e) => setFormExternalNotes(e.target.value)}
                                                    className="w-full border p-2 rounded text-sm"
                                                    placeholder="Detalles..."
                                                />
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </section>

                            {/* 2. TITULAR */}
                            <section className="relative">
                                <h4 className="flex items-center gap-2 text-sm font-bold text-blue-600 uppercase tracking-wider mb-4 border-b pb-2">
                                    <User size={16} /> Titular
                                </h4>
                                <div className="grid grid-cols-1 gap-6 mb-6">
                                    <div>
                                        <label className="block text-sm font-medium mb-1 text-gray-700">
                                            Buscar Huésped *
                                        </label>
                                        <div className="relative">
                                            <Search
                                                className="absolute left-3 top-3 text-gray-400"
                                                size={18}
                                            />
                                            <input
                                                type="text"
                                                value={formGuestSearch || ""}
                                                onChange={(e) => {
                                                    setFormGuestSearch(e.target.value);
                                                    if (!e.target.value) setFormGuestId("");
                                                }}
                                                placeholder="Escriba nombre o documento..."
                                                className={`w-full border rounded-lg shadow-sm pl-10 p-2.5 ${formGuestId
                                                    ? "border-green-500 bg-green-50"
                                                    : "border-gray-300"
                                                    }`}
                                                autoComplete="off"
                                            />
                                            {formGuestSearch &&
                                                !formGuestId &&
                                                filteredGuests.length > 0 && (
                                                    <div className="absolute top-full left-0 w-full bg-white border rounded-lg shadow-xl mt-1 z-20 max-h-48 overflow-auto">
                                                        {filteredGuests.map((g) => (
                                                            <div
                                                                key={g.id}
                                                                onClick={() => selectGuest(g)}
                                                                className="p-3 hover:bg-blue-50 cursor-pointer text-sm border-b last:border-0 flex justify-between"
                                                            >
                                                                <span className="font-bold">
                                                                    {g.full_name}
                                                                </span>
                                                                <span className="text-gray-500 text-xs">
                                                                    {g.document_id}
                                                                </span>
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                        </div>
                                        <div className="mt-2 text-xs flex justify-between items-center">
                                            <span
                                                className={
                                                    formGuestId
                                                        ? "text-green-600 font-bold flex items-center gap-1"
                                                        : "text-gray-500"
                                                }
                                            >
                                                {formGuestId ? (
                                                    <>
                                                        <CheckCircle size={12} /> Huésped seleccionado
                                                    </>
                                                ) : (
                                                    "Seleccione de la lista o cree uno nuevo"
                                                )}
                                            </span>
                                            <button
                                                type="button"
                                                onClick={() => setIsGuestModalOpen(true)}
                                                className="text-blue-600 font-semibold hover:underline flex items-center gap-1 bg-blue-50 px-2 py-1 rounded"
                                            >
                                                <Plus size={14} /> Nuevo Huésped
                                            </button>
                                        </div>
                                    </div>

                                    {/* --- NUEVO: Correo del Huésped --- */}
                                    <div className="bg-blue-50/50 p-4 rounded-lg border border-blue-100">
                                        <label className="block text-sm font-medium mb-1 text-gray-700">
                                            Correo del Huésped
                                        </label>
                                        <input
                                            type="email"
                                            value={formGuestEmail}
                                            onChange={(e) => setFormGuestEmail(e.target.value)}
                                            placeholder="ej: pasajero@email.com"
                                            className="w-full border-gray-300 rounded-lg shadow-sm focus:ring-blue-500 focus:border-blue-500 border p-2.5"
                                        />
                                        <p className="text-xs text-gray-500 mt-1">
                                            Si modifica el correo y guarda, se actualizará la ficha del huésped.
                                        </p>
                                    </div>
                                </div>

                                {/* BILLING TYPE & COMPANY */}
                                <div className="bg-white p-4 rounded-lg border border-gray-200 space-y-4">
                                    <div>
                                        <label className="block text-sm font-medium mb-2 text-gray-700">Tipo de Cliente</label>
                                        <div className="flex gap-4">
                                            <label className="flex items-center gap-2 cursor-pointer">
                                                <input
                                                    type="radio"
                                                    name="billingType"
                                                    value="particular"
                                                    checked={formBillingType === 'particular'}
                                                    onChange={() => {
                                                        setFormBillingType('particular');
                                                        setFormCompanyId("");
                                                    }}
                                                    className="text-blue-600 focus:ring-blue-500"
                                                />
                                                <span className="text-sm">Particular</span>
                                            </label>
                                            <label className="flex items-center gap-2 cursor-pointer">
                                                <input
                                                    type="radio"
                                                    name="billingType"
                                                    value="empresa"
                                                    checked={formBillingType === 'empresa'}
                                                    onChange={() => setFormBillingType('empresa')}
                                                    className="text-blue-600 focus:ring-blue-500"
                                                />
                                                <span className="text-sm">Empresa / Convenio</span>
                                            </label>
                                        </div>
                                    </div>

                                    {formBillingType === 'empresa' && (
                                        <div className="animate-in fade-in slide-in-from-top-2 duration-200">
                                            <label className="block text-sm font-medium mb-1 text-gray-700">
                                                Seleccionar Empresa
                                            </label>
                                            <div className="relative">
                                                <div className="relative">
                                                    <Search className="absolute left-3 top-3 text-gray-400" size={16} />
                                                    <input
                                                        type="text"
                                                        value={companySearch}
                                                        onChange={(e) => {
                                                            setCompanySearch(e.target.value);
                                                            setIsCompanyDropdownOpen(true);
                                                            if (!e.target.value) setFormCompanyId("");
                                                        }}
                                                        onFocus={() => setIsCompanyDropdownOpen(true)}
                                                        placeholder="Buscar empresa..."
                                                        className={`w-full border rounded-lg shadow-sm pl-10 p-2.5 ${formCompanyId ? "border-blue-500 bg-blue-50" : "border-gray-300"
                                                            }`}
                                                    />
                                                    {formCompanyId && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setFormCompanyId("");
                                                                setCompanySearch("");
                                                            }}
                                                            className="absolute right-2 top-2.5 p-1 hover:bg-red-100 rounded-full text-gray-400 hover:text-red-500 transition-colors"
                                                            title="Quitar empresa"
                                                        >
                                                            <X size={14} />
                                                        </button>
                                                    )}
                                                </div>

                                                {isCompanyDropdownOpen && (
                                                    <>
                                                        <div
                                                            className="fixed inset-0 z-10"
                                                            onClick={() => setIsCompanyDropdownOpen(false)}
                                                        ></div>
                                                        <div className="absolute top-full left-0 w-full bg-white border rounded-lg shadow-xl mt-1 z-20 max-h-60 overflow-auto">
                                                            {filteredCompanies.length > 0 ? (
                                                                filteredCompanies.map((c: any) => (
                                                                    <div
                                                                        key={c.id}
                                                                        onClick={() => {
                                                                            setFormCompanyId(String(c.id));
                                                                            setCompanySearch(c.name);
                                                                            setIsCompanyDropdownOpen(false);
                                                                        }}
                                                                        className="p-3 hover:bg-blue-50 cursor-pointer text-sm border-b last:border-0 flex justify-between items-center"
                                                                    >
                                                                        <span className="font-medium">{c.name}</span>
                                                                        {c.id == formCompanyId && (
                                                                            <CheckCircle size={14} className="text-blue-600" />
                                                                        )}
                                                                    </div>
                                                                ))
                                                            ) : (
                                                                <div className="p-4 text-center text-gray-500 text-sm">
                                                                    No se encontraron empresas
                                                                </div>
                                                            )}
                                                        </div>
                                                    </>
                                                )}
                                            </div>
                                            {selectedCompanyData && (
                                                <div className="mt-2 text-xs text-blue-700 bg-blue-50 p-2 rounded border border-blue-100">
                                                    <strong>Convenio:</strong>{' '}
                                                    {selectedCompanyData.discount_type === 'porcentaje'
                                                        ? `${selectedCompanyData.discount_value}% de descuento`
                                                        : selectedCompanyData.discount_type === 'monto_fijo'
                                                            ? `$${selectedCompanyData.discount_value} de descuento`
                                                            : 'Sin descuento especial'
                                                    }
                                                    {selectedCompanyData.credit_days > 0 && ` • Crédito: ${selectedCompanyData.credit_days} días`}
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </section>

                            {/* 3. ACOMPAÑANTES */}
                            <section>
                                <h4 className="flex items-center gap-2 text-sm font-bold text-blue-600 uppercase tracking-wider mb-4 border-b pb-2">
                                    <User size={16} /> Acompañantes
                                </h4>
                                <div className="bg-gray-50 p-4 rounded-lg border">
                                    <div className="space-y-3 mb-4">
                                        {formCompanions.map((c, idx) => (
                                            <div
                                                key={idx}
                                                className="flex items-center justify-between bg-white p-2 rounded shadow-sm border text-sm"
                                            >
                                                <div>
                                                    <span className="font-bold">{c.name}</span>
                                                    {c.document && (
                                                        <span className="text-gray-500 ml-2">
                                                            ({c.document})
                                                        </span>
                                                    )}
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() => removeCompanion(idx)}
                                                    className="text-red-500 hover:bg-red-50 p-1 rounded"
                                                >
                                                    <Trash2 size={14} />
                                                </button>
                                            </div>
                                        ))}
                                        {formCompanions.length === 0 && (
                                            <p className="text-sm text-gray-400 italic text-center py-2">
                                                Sin acompañantes registrados
                                            </p>
                                        )}
                                    </div>

                                    <div className="flex gap-2 items-end relative">
                                        <div className="flex-1 relative">
                                            <label className="block text-xs font-medium mb-1 text-gray-600">
                                                Buscar / Nombre Completo
                                            </label>
                                            <div className="relative">
                                                <input
                                                    type="text"
                                                    value={companionSearchTerm} // Bind to search term instead of newCompName directly
                                                    onChange={(e) => {
                                                        setCompanionSearchTerm(e.target.value);
                                                        setNewCompName(e.target.value); // Sync for manual entry
                                                        if (selectedCompanionGuestId) {
                                                            // If user types after selecting, clear selection to allow "new" or "search again"
                                                            setSelectedCompanionGuestId(null);
                                                            setNewCompDoc("");
                                                        }
                                                    }}
                                                    onFocus={() => {
                                                        if (companionSearchTerm.length >= 2) setShowCompanionDropdown(true);
                                                    }}
                                                    // OnBlur handling is tricky with click events in dropdown. 
                                                    // Usually handled by click-outside listener or timeout.
                                                    // For now relying on click selection.
                                                    className={`w-full border p-2 rounded text-sm ${selectedCompanionGuestId ? 'border-green-500 bg-green-50' : ''}`}
                                                    placeholder="Buscar o escribir nombre..."
                                                    autoComplete="off"
                                                />
                                                {isSearchingCompanions && (
                                                    <div className="absolute right-2 top-2">
                                                        <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-500"></div>
                                                    </div>
                                                )}
                                            </div>

                                            {/* DROPDOWN RESULTADOS */}
                                            {showCompanionDropdown && companionSearchResults.length > 0 && (
                                                <>
                                                    <div
                                                        className="fixed inset-0 z-10"
                                                        onClick={() => setShowCompanionDropdown(false)}
                                                    ></div>
                                                    <div className="absolute top-full left-0 w-full bg-white border rounded-lg shadow-xl mt-1 z-20 max-h-48 overflow-auto">
                                                        {companionSearchResults.map((g) => (
                                                            <div
                                                                key={g.id}
                                                                onClick={() => selectCompanionFromSearch(g)}
                                                                className="p-2 hover:bg-blue-50 cursor-pointer text-sm border-b last:border-0 flex flex-col"
                                                            >
                                                                <span className="font-bold">{g.full_name}</span>
                                                                <span className="text-gray-500 text-xs">
                                                                    {g.document_id ? `Doc: ${g.document_id}` : 'Sin doc'}
                                                                    {g.email ? ` • ${g.email}` : ''}
                                                                </span>
                                                            </div>
                                                        ))}
                                                    </div>
                                                </>
                                            )}
                                        </div>
                                        <div className="w-1/3">
                                            <label className="block text-xs font-medium mb-1 text-gray-600">
                                                Documento
                                            </label>
                                            <input
                                                type="text"
                                                value={newCompDoc}
                                                onChange={(e) => setNewCompDoc(e.target.value)}
                                                className="w-full border p-2 rounded text-sm"
                                                placeholder="DNI / Pasaporte"
                                                readOnly={!!selectedCompanionGuestId} // Read-only if selected from list? Or allow edit? 
                                            // User might want to update it. Let's allowing edit but maybe Visual cue?
                                            // Requirement says "Evitar duplicados", so preserving ID is key.
                                            // If they edit the doc, does it matter? It updates the companion entry locally.
                                            // Ideally valid guests shouldn't need doc edit here.
                                            />
                                        </div>
                                        <button
                                            type="button"
                                            onClick={handleAddCompanion}
                                            className="bg-blue-100 text-blue-700 p-2 rounded hover:bg-blue-200 font-bold text-sm h-[38px] w-[38px] flex items-center justify-center"
                                            title="Agregar Acompañante"
                                        >
                                            <Plus size={18} />
                                        </button>
                                    </div>
                                </div>
                            </section>



                            {/* 4. HORARIOS */}
                            <section>
                                <h4 className="flex items-center gap-2 text-sm font-bold text-blue-600 uppercase tracking-wider mb-4 border-b pb-2">
                                    <Clock size={16} /> Horarios (Opcional)
                                </h4>
                                <div className="grid grid-cols-2 gap-6">
                                    <div>
                                        <label className="block text-sm font-medium mb-1 text-gray-700">
                                            Hora de Llegada
                                        </label>
                                        <input
                                            type="time"
                                            value={formArrivalTime}
                                            onChange={(e) => setFormArrivalTime(e.target.value)}
                                            className="w-full border p-2.5 rounded-lg border-gray-300"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium mb-1 text-gray-700">
                                            Hora Desayuno
                                        </label>
                                        <input
                                            type="time"
                                            value={formBreakfastTime}
                                            onChange={(e) => setFormBreakfastTime(e.target.value)}
                                            className="w-full border p-2.5 rounded-lg border-gray-300"
                                        />
                                    </div>
                                </div>
                            </section>

                            {/* 5. DETALLES */}
                            <section>
                                <h4 className="flex items-center gap-2 text-sm font-bold text-blue-600 uppercase tracking-wider mb-4 border-b pb-2">
                                    <FileText size={16} /> Detalles
                                </h4>
                                <div>
                                    <label className="block text-sm font-medium mb-1 text-gray-700">
                                        Notas Internas
                                    </label>
                                    <textarea
                                        value={formNotes}
                                        onChange={(e) => setFormNotes(e.target.value)}
                                        className="w-full border border-gray-300 p-2.5 rounded-lg h-24 focus:ring-blue-500 focus:border-blue-500"
                                        placeholder="Preferencias, nombres de acompañantes, etc..."
                                    />
                                </div>
                            </section>
                        </div>

                        {/* RIGHT COLUMN */}
                        <div className="lg:col-span-4 space-y-6 bg-gray-50 p-6 rounded-xl border h-fit">
                            <div>
                                <h4 className="text-sm font-bold text-gray-700 uppercase mb-3 flex items-center gap-2">
                                    <AlertCircle size={16} /> Estado
                                </h4>
                                <select
                                    value={formStatus}
                                    onChange={(e) => setFormStatus(e.target.value)}
                                    className="w-full border border-gray-300 p-2.5 rounded-lg font-medium text-gray-700 mb-3"
                                >
                                    <option value="pending">🟡 Pendiente</option>
                                    <option value="confirmed">🟢 Confirmada</option>
                                    <option value="checked_in">🔵 Check-in</option>
                                    <option value="checked_out">⚫ Check-out</option>
                                    <option value="cancelled">🔴 Cancelada</option>
                                    <option value="rechazada">⛔ Rechazada</option>
                                    <option value="blocked">🚫 Bloqueada</option>
                                </select>

                                {!reservationToEdit && historicalNeeded && formStatus === "checked_out" && (
                                    <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm" data-testid="historical-entry">
                                        <label htmlFor="historical-reason" className="block text-xs font-bold text-amber-900 uppercase mb-1">Motivo del ingreso histórico (obligatorio, 10 a 300 caracteres)</label>
                                        <textarea id="historical-reason" value={historicalReason} maxLength={300} rows={2} onChange={(e) => setHistoricalReason(e.target.value)}
                                            className="w-full border border-amber-300 p-2 rounded-lg bg-white" placeholder="Ej.: estadía anterior al sistema, regularizada con la empresa" />
                                        <p className="mt-1 text-xs text-amber-900">{historicalReason.trim().length}/300 · Solo para estadías ya finalizadas (salida anterior a hoy). Queda registrado con su usuario y fecha y la documentación pendiente sigue en seguimiento. Para quien se retira hoy use el check-out normal.</p>
                                    </div>
                                )}

                                <label className="block text-xs font-bold text-gray-500 uppercase mb-1">
                                    Fuente
                                </label>
                                <select
                                    value={formSource}
                                    onChange={(e) => setFormSource(e.target.value)}
                                    className="w-full border border-gray-300 p-2 rounded text-sm"
                                >
                                    <option value="manual">Mostrador / Teléfono</option>
                                    <option value="booking">Booking.com</option>
                                    <option value="airbnb">Airbnb</option>
                                    <option value="expedia">Expedia</option>
                                    <option value="web">Web Propia</option>
                                </select>
                            </div>

                            <hr className="border-gray-200" />

                            <div>
                                <h4 className="text-sm font-bold text-gray-700 uppercase mb-3 flex items-center gap-2">
                                    <CreditCard size={16} /> Pago
                                </h4>
                                <div className="space-y-4">
                                    <div>
                                        {/* LB-TAR-01 Fase 3B: para una reserva particular directa CON tarifa pública, la
                                            excepción se ingresa siempre como tarifa POR NOCHE, nunca como total de estadía
                                            (evita la ambigüedad real observada en testing: reserva #373, $90.000 tecleado
                                            queriendo decir "por noche" e interpretado como total de 2 noches). */}
                                        {isParticularDirectCreate && suggestedPublicTotal ? (
                                            <>
                                                <div className="grid grid-cols-2 gap-3 text-sm">
                                                    <div>
                                                        <span className="block text-xs font-bold text-gray-500 uppercase">Tarifa oficial / noche</span>
                                                        <span className="block text-base font-semibold text-gray-700">
                                                            ${suggestedPublicTotal.nightly_rate_clp.toLocaleString("es-CL")}
                                                        </span>
                                                    </div>
                                                    <div>
                                                        <span className="block text-xs font-bold text-gray-500 uppercase">Noches</span>
                                                        <span className="block text-base font-semibold text-gray-700">{suggestedPublicTotal.nights}</span>
                                                    </div>
                                                </div>

                                                {isSuperadmin ? (
                                                    <div className="mt-3">
                                                        <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Tarifa efectiva / noche (editable solo por superadmin)</label>
                                                        <input
                                                            type="number"
                                                            min="0"
                                                            value={nightlyRateOverrideInput}
                                                            onChange={(e) => setNightlyRateOverrideInput(e.target.value)}
                                                            placeholder={String(suggestedPublicTotal.nightly_rate_clp)}
                                                            className="w-full border border-gray-300 p-2 rounded text-sm"
                                                        />
                                                        <p className="mt-1 text-xs text-slate-400">
                                                            Vacío o igual a ${suggestedPublicTotal.nightly_rate_clp.toLocaleString("es-CL")} = sin excepción (tarifa oficial).
                                                        </p>
                                                    </div>
                                                ) : (
                                                    <p className="mt-2 text-xs text-slate-400">Tarifa pública fija: solo un superadmin puede autorizar una tarifa por noche distinta.</p>
                                                )}

                                                {priceDiffersFromPublicRate && effectiveNightlyRate != null && (
                                                    <p className={`mt-2 text-sm font-semibold ${effectiveNightlyRate < suggestedPublicTotal.nightly_rate_clp ? "text-emerald-700" : "text-amber-700"}`}>
                                                        {effectiveNightlyRate < suggestedPublicTotal.nightly_rate_clp ? "Descuento" : "Recargo"}: $
                                                        {Math.abs((effectiveTotal ?? 0) - suggestedPublicTotal.total_clp).toLocaleString("es-CL")}
                                                    </p>
                                                )}

                                                <label className="block text-sm font-bold text-gray-800 mt-3 mb-1">
                                                    Total calculado de la estadía (CLP, con IVA)
                                                </label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    required
                                                    value={formTotalPrice}
                                                    readOnly
                                                    className="w-full border-blue-200 ring-2 ring-blue-50 p-2.5 rounded-lg text-lg font-bold text-right text-blue-800 bg-slate-50 cursor-not-allowed"
                                                    placeholder="$ 0"
                                                />
                                                <p className="mt-1 text-xs text-slate-500">
                                                    ${(effectiveNightlyRate ?? suggestedPublicTotal.nightly_rate_clp).toLocaleString("es-CL")} × {suggestedPublicTotal.nights} noche(s) = $
                                                    {(effectiveTotal ?? suggestedPublicTotal.total_clp).toLocaleString("es-CL")} (con IVA). El total nunca se edita directamente: se calcula siempre a partir de la tarifa por noche.
                                                </p>

                                                {isSuperadmin && priceDiffersFromPublicRate && (
                                                    <div className="mt-2">
                                                        <label className="block text-xs font-bold text-amber-700 uppercase mb-1">Motivo de la excepción tarifaria (obligatorio para cobrar una tarifa por noche distinta a la oficial)</label>
                                                        <input
                                                            type="text"
                                                            value={priceOverrideReason}
                                                            onChange={(e) => setPriceOverrideReason(e.target.value)}
                                                            className="w-full border border-amber-300 p-2 rounded text-sm"
                                                            placeholder="Ej.: cortesía autorizada, promoción puntual…"
                                                        />
                                                        <p className="mt-1 text-xs text-amber-700">Sin motivo, el servidor igual guardará la tarifa oficial (${suggestedPublicTotal.total_clp.toLocaleString("es-CL")}).</p>
                                                    </div>
                                                )}
                                            </>
                                        ) : (
                                            <>
                                                <label className="block text-sm font-bold text-gray-800 mb-1">
                                                    Total (CLP)
                                                </label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    required
                                                    value={formTotalPrice}
                                                    onChange={(e) => setFormTotalPrice(e.target.value)}
                                                    readOnly={priceLocked}
                                                    className={`w-full border-blue-200 ring-2 ring-blue-50 p-2.5 rounded-lg text-lg font-bold text-right text-blue-800 ${priceLocked ? "bg-slate-50 cursor-not-allowed" : ""}`}
                                                    placeholder="$ 0"
                                                />
                                                {priceLocked && <p className="mt-1 text-xs text-slate-500">Importe acordado: solo un superadministrador puede cambiarlo.</p>}
                                                {totalOptions.length > 0 && (
                                                    <div className="mt-2 flex flex-wrap gap-2">
                                                        {totalOptions.map((o) => (
                                                            <button key={o.label} type="button" onClick={() => setFormTotalPrice(String(o.value))}
                                                                className={`px-2 py-1 border rounded text-xs ${Number(formTotalPrice) === o.value ? "border-blue-500 bg-blue-50" : "border-slate-300"}`}>
                                                                {o.label}: ${o.value.toLocaleString("es-CL")}
                                                            </button>
                                                        ))}
                                                    </div>
                                                )}
                                                {reservationToEdit && isSuperadmin && Number(formTotalPrice) !== storedTotal && !totalOptions.some((o) => o.value === Number(formTotalPrice)) && (
                                                    <input type="text" value={priceOverrideReason} onChange={(e) => setPriceOverrideReason(e.target.value)}
                                                        className="mt-2 w-full border border-amber-300 p-2 rounded text-sm" placeholder="Motivo del cambio de precio (obligatorio)" />
                                                )}
                                                {isParticularDirectCreate && publicRates && formRoomId && nights > 0 && (
                                                    <p className="mt-1 text-xs text-amber-600">Sin tarifa pública configurada para este tipo de habitación: el total se deja a ingreso manual.</p>
                                                )}
                                            </>
                                        )}
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-500 uppercase mb-1">
                                            Forma de Pago
                                        </label>
                                        <select
                                            value={formPaymentMethod}
                                            onChange={(e) => setFormPaymentMethod(e.target.value)}
                                            className="w-full border p-2 rounded text-sm"
                                        >
                                            <option value="efectivo">Efectivo</option>
                                            <option value="tarjeta">Tarjeta (Crédito/Débito)</option>
                                            <option value="transferencia">Transferencia</option>
                                            <option value="pendiente">Pendiente</option>
                                        </select>
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-gray-500 uppercase mb-1">
                                            Facturación
                                        </label>
                                        <select
                                            value={formInvoiceStatus}
                                            onChange={(e) => setFormInvoiceStatus(e.target.value)}
                                            className="w-full border p-2 rounded text-sm"
                                        >
                                            <option value="pending">Pendiente de Doc.</option>
                                            <option value="invoiced">Factura / Boleta Emitida</option>
                                            <option value="partial">Abono Parcial</option>
                                        </select>
                                    </div>

                                    {formInvoiceStatus !== "pending" && (
                                        <div>
                                            <label className="block text-xs font-bold text-gray-500 uppercase mb-1">
                                                Nº Documento
                                            </label>
                                            <input
                                                type="text"
                                                value={formInvoiceNumber}
                                                onChange={(e) => setFormInvoiceNumber(e.target.value)}
                                                className="w-full border p-2 rounded text-sm"
                                                placeholder="Ej: 123456"
                                            />
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* FOOTER */}
                    <div className="p-6 border-t bg-gray-50 rounded-b-xl flex justify-between items-center sticky bottom-0 z-10">
                        <div className="text-sm text-gray-500 flex items-center gap-3">
                            {reservationToEdit ? (
                                <>
                                    <span>
                                        Reserva <b>#{(reservationToEdit as any).id}</b>
                                    </span>
                                </>
                            ) : (
                                "Creando nueva reserva"
                            )}
                        </div>
                        <div className="flex gap-3 items-center">
                            {reservationToEdit && (
                                <>
                                    <div className="flex mr-2 gap-2 border-r pr-4">
                                        <button
                                            type="button"
                                            onClick={handleDownloadPdf}
                                            disabled={isSubmitting || isDeleting || isSendingEmail}
                                            className="p-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 flex items-center gap-2 text-sm disabled:opacity-50"
                                            title="Descargar Comprobante PDF"
                                        >
                                            <FileDown size={18} />
                                            <span className="hidden xl:inline">PDF</span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleSendEmail}
                                            disabled={isSubmitting || isDeleting || isSendingEmail}
                                            className="p-2 border border-blue-200 text-blue-700 bg-blue-50 rounded-lg hover:bg-blue-100 flex items-center gap-2 text-sm disabled:opacity-50"
                                            title="Enviar Comprobante por Correo (Solo Email)"
                                        >
                                            <Mail size={18} />
                                            <span className="hidden xl:inline">{isSendingEmail ? "Enviando..." : "Email"}</span>
                                        </button>
                                    </div>

                                    <button
                                        type="button"
                                        onClick={handleDelete}
                                        disabled={isDeleting || isSubmitting || isSendingEmail}
                                        className="px-3 py-2.5 border border-red-500 text-red-600 font-semibold rounded-lg hover:bg-red-50 text-sm flex items-center gap-2 disabled:opacity-60"
                                        title="Eliminar Reserva"
                                    >
                                        <Trash2 size={16} />
                                    </button>
                                </>
                            )}
                            <button
                                type="button"
                                onClick={onClose}
                                disabled={isSubmitting || isDeleting || isSendingEmail}
                                className="px-5 py-2.5 text-gray-600 font-medium hover:bg-gray-200 rounded-lg transition-colors text-sm disabled:opacity-60"
                            >
                                Cancelar
                            </button>

                            {/* BOTÓN: GUARDAR */}
                            <button
                                type="submit"
                                disabled={isSubmitting || isDeleting || overlapBlocked}
                                className="px-6 py-2.5 border border-blue-600 text-blue-600 bg-white font-bold rounded-lg hover:bg-blue-50 transition-colors text-sm disabled:opacity-60"
                            >
                                {isSubmitting && !isSendingEmail ? "Guardando..." : "Guardar"}
                            </button>

                            {/* BOTÓN: GUARDAR Y ENVIAR VOUCHER */}
                            <button
                                type="button"
                                onClick={handleSaveAndSendVoucher}
                                disabled={isSubmitting || isDeleting || overlapBlocked}
                                className="px-6 py-2.5 bg-blue-600 text-white font-bold rounded-lg hover:bg-blue-700 shadow-lg transition-transform active:scale-95 text-sm disabled:opacity-60 flex items-center gap-2"
                            >
                                <Mail size={16} className="text-blue-100" />
                                {isSubmitting && isSendingEmail /* isSendingEmail is redundant if I use isSubmitting for everything, but let's keep logic cleaner */
                                    ? "Enviando..."
                                    : "Guardar y Enviar Voucher"}
                            </button>
                        </div>
                    </div>
                </form >
            </div >

            {/* POP-UP: HABITACIÓN OCUPADA */}
            {docPending && (
                <CheckoutDocDialog
                    info={docPending}
                    busy={isSubmitting}
                    onCancel={() => setDocPending(null)}
                    onConfirm={(review) => {
                        docReviewRef.current = review;
                        setDocPending(null);
                        void handleSubmit();
                    }}
                />
            )}
            {showOverlapModal && overlapConflicts.length > 0 && (
                <div className="fixed inset-0 bg-black/70 z-[70] flex items-center justify-center p-4" role="dialog" aria-modal="true">
                    <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6">
                        <h3 className="text-lg font-bold text-red-700">Habitación ocupada</h3>
                        <p className="mt-2 text-sm text-gray-700">Esta habitación ya tiene reserva en esas fechas.</p>
                        <ul className="mt-3 space-y-2 text-sm text-gray-800 max-h-60 overflow-y-auto">
                            {overlapConflicts.map((c) => (
                                <li key={c.id} className="rounded border border-red-200 bg-red-50 p-2">
                                    <b>{c.code ?? `#${c.id}`}</b> · {c.guest_name ?? "sin huésped"} · {overlapStatusLabel(c.status)}
                                    <br />
                                    {formatDMY(c.check_in)} al {formatDMY(c.check_out)}
                                </li>
                            ))}
                        </ul>
                        <div className="mt-5 flex justify-end gap-3">
                            {isSuperadmin && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setAllowOverlap(true);
                                        setShowOverlapModal(false);
                                    }}
                                    className="px-4 py-2 border border-amber-500 text-amber-700 font-semibold rounded-lg hover:bg-amber-50 text-sm"
                                >
                                    Autorizar solapamiento
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => setShowOverlapModal(false)}
                                className="px-4 py-2 bg-blue-600 text-white font-semibold rounded-lg hover:bg-blue-700 text-sm"
                            >
                                Cambiar datos
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* QUICK CREATE GUEST SUB-MODAL */}
            {
                isGuestModalOpen && (
                    <div className="fixed inset-0 bg-black/70 z-[60] flex items-center justify-center p-4">
                        <div className="bg-white rounded-lg shadow-2xl p-6 w-full max-w-sm border-2 border-blue-100">
                            <h4 className="text-lg font-bold mb-4 flex items-center gap-2">
                                <User size={20} /> Nuevo Huésped
                            </h4>
                            <div className="space-y-4">
                                <div>
                                    <label className="block text-sm font-medium mb-1">
                                        Nombre Completo *
                                    </label>
                                    <input
                                        type="text"
                                        className="w-full border p-2.5 rounded-lg focus:ring-2 focus:ring-blue-500"
                                        autoFocus
                                        value={newGuestName}
                                        onChange={(e) => setNewGuestName(e.target.value)}
                                        placeholder="Ej: Juan Pérez"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium mb-1">
                                        Email (Opcional)
                                    </label>
                                    <input
                                        type="email"
                                        className="w-full border p-2.5 rounded-lg"
                                        value={newGuestEmail}
                                        onChange={(e) => setNewGuestEmail(e.target.value)}
                                        placeholder="juan@email.com"
                                    />
                                </div>
                                <div className="flex justify-end gap-2 pt-4">
                                    <button
                                        onClick={() => setIsGuestModalOpen(false)}
                                        type="button"
                                        className="px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100 rounded"
                                        disabled={isCreatingGuest}
                                    >
                                        Cancelar
                                    </button>
                                    <button
                                        onClick={handleCreateGuest}
                                        type="button"
                                        disabled={isCreatingGuest}
                                        className="px-4 py-1.5 text-sm bg-blue-600 text-white font-bold rounded hover:bg-blue-700 disabled:opacity-60"
                                    >
                                        {isCreatingGuest ? "Creando..." : "Crear y Usar"}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                )
            }
        </div >
    );
}
