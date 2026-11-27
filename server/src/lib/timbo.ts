// ============================================================
// Cliente de la API pública de TIMBO (futsal de Paraná - APFS)
// ------------------------------------------------------------
// Descubierta el 07/08: base admin.timbo.futbol/api + headers
// obligatorios Rav y Api-Version = 99999999999 (bundle Nuxt S2).
// La fuente de verdad del fixture del club es esta API; el
// sync escribe en la tabla Match (timboId) del lado nuestro.
// ============================================================

/** Zona horaria del torneo (Paraná, Entre Ríos) — fija UTC-3 sin DST. */
export const ARG_TZ_OFFSET_MS = -3 * 60 * 60 * 1000;

/**
 * Ventana del "finde" (viernes 00:00 → lunes 23:59 en hora ARG).
 * Correcta incluso corriendo en UTC (serverless): calcula el día
 * local en UTC-3 y devuelve límites absolutos (epoch).
 *
 * Regla: el finde EN CURSO es viernes→lunes. Por eso el LUNES sigue
 * perteneciendo al finde que recién termina (puede haber partidos ese
 * día). Recién desde el MARTES se muestra la fecha siguiente.
 */
export function weekendWindowArg(now: Date): { start: Date; end: Date } {
  const localNow = new Date(now.getTime() + ARG_TZ_OFFSET_MS); // "hora ARG" como si fuera UTC
  const day = localNow.getUTCDay(); // 0=dom 1=lun ... 5=vie 6=sáb
  const fridayLocal = new Date(
    Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate(), 0, 0, 0, 0)
  );
  if (day >= 5 || day === 0 || day === 1) {
    // vie/sáb/dom + LUNES → el finde en curso (volver al viernes:
    // vie=0, sáb=1, dom=2 y lun=3 días atrás; fórmula ((day+2)%7))
    fridayLocal.setUTCDate(fridayLocal.getUTCDate() - ((day + 2) % 7));
  } else {
    // mar→jue → el próximo viernes
    fridayLocal.setUTCDate(fridayLocal.getUTCDate() + ((5 - day + 7) % 7));
  }
  const endLocal = new Date(fridayLocal);
  endLocal.setUTCDate(endLocal.getUTCDate() + 3); // lunes
  endLocal.setUTCHours(23, 59, 59, 999);
  // volver a epoch real (restar el offset que sumamos)
  const start = new Date(fridayLocal.getTime() - ARG_TZ_OFFSET_MS);
  const end = new Date(endLocal.getTime() - ARG_TZ_OFFSET_MS);
  return { start, end };
}

/**
 * Inicio de la semana en curso en hora ARG (UTC-3):
 * Lunes 00:00:00.000 ARG expresado como epoch UTC.
 */
export function weekStartArg(now: Date): Date {
  const localNow = new Date(now.getTime() + ARG_TZ_OFFSET_MS);
  const day = localNow.getUTCDay(); // 0=dom, 1=lun ... 6=sáb
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const mondayLocal = new Date(
    Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate(), 0, 0, 0, 0)
  );
  mondayLocal.setUTCDate(mondayLocal.getUTCDate() + diffToMonday);
  return new Date(mondayLocal.getTime() - ARG_TZ_OFFSET_MS);
}

const TIMBO_BASE = "https://admin.timbo.futbol/api";
const TIMBO_HEADERS = {
  "User-Agent": "jh-futsal-sync/1.0",
  Rav: "99999999999",
  "Api-Version": "99999999999",
  Accept: "application/json",
} as const;

// Edición activa actual del torneo APFS (Clausura 2026).
// Podés pasar múltiples ediciones separadas por coma en TIMBO_EDITION_IDS.
export const TIMBO_EDITION_ID = 836000892; // clausura-2026-31
export function getActiveEditionIds(): number[] {
  const raw = process.env.TIMBO_EDITION_IDS;
  if (!raw) return [TIMBO_EDITION_ID];
  const ids = raw
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  return ids.length > 0 ? ids : [TIMBO_EDITION_ID];
}
export const TIMBO_TOURNAMENT_SLUG = "competencia-oficial-apfs";

export interface ITimboPosition {
  roster?: { team?: { id?: number; name?: string } };
  name?: string;
}

export interface ITimboMatch {
  id: number;
  round: number;
  date_iso?: string | null;
  /** Hora real del partido (fecha ficticia 1970-01-01, solo importa la hora). */
  time_iso?: string | null;
  /** Fecha legible de TIMBO (ej. "dom. 30/08/26 - 20:30"). */
  date?: string | null;
  field?: { name?: string } | null;
  positions: ITimboPosition[];
  goals?: number[] | null;
  /** true cuando el partido está finalizado en TIMBO */
  closed?: boolean;
  /** 1 = TIMBO muestra el resultado públicamente */
  show_result?: number;
}

export interface ITimboZone {
  id: number;
  name: string;
}

/** GET con headers TIMBO; lanza si error de red o !ok. */
export async function timboFetch(path: string): Promise<unknown> {
  const res = await fetch(`${TIMBO_BASE}${path}`, { headers: TIMBO_HEADERS });
  if (!res.ok) throw new Error(`TIMBO ${res.status} en ${path}`);
  return res.json();
}

/** Partidos de una zona (categoría) en una ronda. Devuelve [] si no hay. */
export async function getZoneMatches(
  zoneId: number,
  round: number,
  editionId: number = TIMBO_EDITION_ID
): Promise<ITimboMatch[]> {
  const url = `/embeded/editions/${editionId}/fixtures/${zoneId}?round=${round}`;
  const json = (await timboFetch(url)) as { matches?: ITimboMatch[] } | null;
  if (!json || !Array.isArray(json.matches)) return [];
  return json.matches.filter((m) => m && typeof m.id === "number");
}

// ------------------------------------------------------------
// Descubrimiento de zonas por ronda.
// TIMBO agrupa el fixture en "zonas" (fase regular, 4tos, semis,
// llaves de eliminación directa, etc.) con IDs propios. Tanto las
// zonas de grupos como las llaves de eliminación directa aparecen
// en `fixtures?round=N` con `count_matches > 0`.
// ------------------------------------------------------------

export interface ITimboCategory {
  id: number;
  name: string;
  /** Última ronda con partidos jugados/publicados. */
  current_round: number;
  /** Cantidad total de rondas de la categoría (incluye playoffs/eliminación directa). */
  round_count: number;
}

export interface ITimboActiveZone {
  /** zoneId (para getZoneMatches) */
  id: number;
  name: string;
  /** categoryZone: id de la categoría a la que pertenece */
  categoryZone: number;
  categoryName: string;
  count_matches: number;
}

/** Parsea la respuesta de `/embeded/editions/{id}/categories`. */
export function parseEditionCategories(json: unknown): ITimboCategory[] {
  if (!Array.isArray(json)) return [];
  const out: ITimboCategory[] = [];
  for (const c of json as Array<Partial<ITimboCategory> | null>) {
    if (!c || typeof c.id !== "number" || typeof c.name !== "string") continue;
    out.push({
      id: c.id,
      name: c.name,
      current_round: typeof c.current_round === "number" ? c.current_round : 1,
      round_count: typeof c.round_count === "number" ? c.round_count : 1,
    });
  }
  return out;
}

/** Parsea la respuesta de `/embeded/editions/{id}/fixtures?round=N`. */
export function parseActiveZones(json: unknown): ITimboActiveZone[] {
  if (!Array.isArray(json)) return [];
  const out: ITimboActiveZone[] = [];
  for (const cat of json as Array<{
    id?: number;
    name?: string;
    zones?: Array<{ id?: number; name?: string; count_matches?: number }> | null;
  } | null>) {
    if (!cat || typeof cat.id !== "number" || !Array.isArray(cat.zones)) continue;
    for (const z of cat.zones) {
      if (!z || typeof z.id !== "number") continue;
      out.push({
        id: z.id,
        name: z.name ?? "",
        categoryZone: cat.id,
        categoryName: cat.name ?? "",
        count_matches: typeof z.count_matches === "number" ? z.count_matches : 0,
      });
    }
  }
  return out;
}

/** Categorías de la edición activa (con rondas actual y total). */
export async function getEditionCategories(editionId: number = TIMBO_EDITION_ID): Promise<ITimboCategory[]> {
  return parseEditionCategories(await timboFetch(`/embeded/editions/${editionId}/categories`));
}

/** Zonas / llaves con partidos en la ronda N de la edición (incluye fases eliminatorias). */
export async function getActiveZones(round: number, editionId: number = TIMBO_EDITION_ID): Promise<ITimboActiveZone[]> {
  return parseActiveZones(await timboFetch(`/embeded/editions/${editionId}/fixtures?round=${round}`));
}

/** Config del club para un nombre de categoría TIMBO (normalizado), o null. */
export function clubZoneByName(categoryName: string): IClubZoneMapping | null {
  const n = norm(categoryName);
  if (!n) return null;
  return (
    CLUB_ZONES.find((z) => norm(z.timboCategoryName) === n) ??
    CLUB_ZONES.find((z) => n.includes(norm(z.timboCategoryName))) ??
    null
  );
}

/** Normaliza para comparar: mayúsculas sin tildes ni espacios extra. */
export function norm(name?: string | null): string {
  return (name ?? "")
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // quita tildes
    .replace(/\s+/g, " ")
    .trim();
}

/** ¿El partido involucra al club José Hernández? */
export function involvesClub(m: ITimboMatch): boolean {
  return m.positions.some((p) => norm(p.roster?.team?.name).startsWith("JOSE HERNANDEZ"));
}

/**
 * Datos del club dentro del partido: rival e isHome, detectando el nombre
 * TIMBO real del club ("JOSÉ HERNÁNDEZ A/C/NEGRO..."), no el nombre del Team
 * en nuestra BD (ej. "C20" vs "JOSE HERNÁNDEZ A").
 */
export function clubInfoFromMatch(m: ITimboMatch): { isHome: boolean; rival: string } {
  const isClub = (p: ITimboPosition) => norm(p.roster?.team?.name).startsWith("JOSE HERNANDEZ");
  const clubIdx = m.positions.findIndex(isClub);
  if (clubIdx === -1) return { isHome: false, rival: "Por confirmar" };
  const rivalIdx = clubIdx === 0 ? 1 : 0;
  const rival = m.positions[rivalIdx]?.roster?.team?.name ?? "Por confirmar";
  return { isHome: clubIdx === 0, rival };
}

/**
 * Resultado del partido para el club: los goles de TIMBO vienen alineados
 * por índice con `positions` (home en 0, visita en 1). Devuelve null si el
 * partido no está cerrado o TIMBO no publica el resultado todavía
 * (goals puede venir como [2] o [] durante el desarrollo del partido).
 */
export function resultFromMatch(m: ITimboMatch): { clubGoals: number; rivalGoals: number } | null {
  if (!m.closed || m.show_result !== 1) return null;
  const goals = m.goals;
  if (!goals || goals.length < 2) return null;
  const isClub = (p: ITimboPosition) => norm(p.roster?.team?.name).startsWith("JOSE HERNANDEZ");
  const clubIdx = m.positions.findIndex(isClub);
  if (clubIdx === -1) return null;
  const rivalIdx = clubIdx === 0 ? 1 : 0;
  const clubGoals = goals[clubIdx];
  const rivalGoals = goals[rivalIdx];
  if (clubGoals == null || rivalGoals == null) return null;
  return { clubGoals, rivalGoals };
}

// ------------------------------------------------------------
// Mapeo de categorías TIMBO → equipos del club
// (source de verdad del seed). Si el club no tiene equipo en
// esa categoría (C9, Tercera Div) se omite.
// El nombre devuelto es el nombre del Team en nuestra BD.
// ------------------------------------------------------------

export interface IClubZoneMapping {
  /** zoneId de la categoría en TIMBO (de la edición activa) */
  categoryZone: number;
  /** nombre de la categoría en TIMBO (match normalizado) */
  timboCategoryName: string;
  /** equipos del club que juegan en esa categoría: nombre TIMBO → nombre del Team en BD */
  teams: Array<{ timboName: string; clubTeamName: string }>;
}

export const CLUB_ZONES: IClubZoneMapping[] = [
  { categoryZone: 988433371, timboCategoryName: "C11", teams: [{ timboName: "JOSE HERNANDEZ A", clubTeamName: "C11" }] },
  { categoryZone: 459559666, timboCategoryName: "C13", teams: [{ timboName: "JOSE HERNANDEZ A", clubTeamName: "C13" }] },
  { categoryZone: 1777915026, timboCategoryName: "C15", teams: [{ timboName: "JOSE HERNANDEZ A", clubTeamName: "C15" }] },
  { categoryZone: 1931711571, timboCategoryName: "C17", teams: [{ timboName: "JOSE HERNANDEZ A", clubTeamName: "C17" }] },
  { categoryZone: 1418548496, timboCategoryName: "C20 Masculina", teams: [{ timboName: "JOSE HERNANDEZ A", clubTeamName: "C20" }] },
  { categoryZone: 1620054040, timboCategoryName: "C20 Femenina", teams: [{ timboName: "JOSE HERNANDEZ A", clubTeamName: "C20 FEM" }] },
  { categoryZone: 933248058, timboCategoryName: "Elite Femenina", teams: [{ timboName: "JOSE HERNANDEZ A", clubTeamName: "1ra Fem" }] },
  { categoryZone: 640741674, timboCategoryName: "Elite Masculina", teams: [{ timboName: "JOSE HERNANDEZ A", clubTeamName: "JH ELITE" }] },
  {
    categoryZone: 2137527202,
    timboCategoryName: "Segunda División",
    teams: [
      { timboName: "JOSE HERNANDEZ C", clubTeamName: "JH C" },
      { timboName: "JOSE HERNANDEZ NEGRO", clubTeamName: "JH NEGRO" },
    ],
  },
  {
    categoryZone: 207747613,
    timboCategoryName: "COPA PARANÁ MASCULINA",
    teams: [
      { timboName: "JOSE HERNANDEZ A", clubTeamName: "JH ELITE" },
      { timboName: "JOSE HERNANDEZ C", clubTeamName: "JH C" },
      { timboName: "JOSE HERNANDEZ NEGRO", clubTeamName: "JH NEGRO" },
    ],
  },
  // Torneo Finalización Elite Femenina (nov-dic 2026): misma categoría 1ra Fem.
  // TIMBO lo crea como categoría separada dentro de la misma edición (836000892).
  {
    categoryZone: 1832293692,
    timboCategoryName: "TORNEO FINALIZACIÓN ELITE FEMENINA",
    teams: [{ timboName: "JOSE HERNANDEZ A", clubTeamName: "1ra Fem" }],
  },
];

/** Equipo del club que corresponde al partido dado (por nombre TIMBO), o null. */
export function clubTeamForMatch(m: ITimboMatch, zoneCfg: IClubZoneMapping): string | null {
  for (const t of zoneCfg.teams) {
    // El partido es del club si algún equipo del partido matchea el nombre TIMBO.
    // Se toma el del home (positions[0]) en el clásico JH C vs JH NEGRO.
    const all = m.positions.map((p) => norm(p.roster?.team?.name));
    const exact = all.some((n) => n === norm(t.timboName));
    const homeMatch = norm(m.positions[0]?.roster?.team?.name) === norm(t.timboName);
    if (exact || homeMatch) return t.clubTeamName;
  }
  // Fallback: nombres genéricos del club (JOSE HERNANDEZ sin sufijo) en categorías con un solo equipo
  if (zoneCfg.teams.length === 1 && involvesClub(m)) return zoneCfg.teams[0].clubTeamName;
  return null;
}
