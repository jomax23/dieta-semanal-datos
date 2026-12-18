/**
 * Servidor de búsqueda de recetas para la app "Dieta semanal".
 *
 * POST /recetas  { ingredientes, tipo, evitar, quitados, n }
 *   -> Claude busca en internet recetas que encajen con tus ingredientes y
 *      devuelve las recetas en JSON, cada una con el enlace de donde sale.
 *
 * Los valores nutricionales NO los pone el modelo: la app los calcula con sus
 * propios datos a partir de los ingredientes y cantidades.
 *
 * Secretos (wrangler secret put / GitHub Actions):
 *   ANTHROPIC_API_KEY  clave de la API de Claude
 *   CODIGO_ACCESO      código que la app manda en la cabecera X-Codigo
 * Variable: ORIGENES   orígenes permitidos para CORS, separados por comas
 */
import Anthropic from '@anthropic-ai/sdk'
import type { BetaMessageParam, BetaToolUnion, BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages/messages'

export interface Env {
  ANTHROPIC_API_KEY: string
  CODIGO_ACCESO: string
  ORIGENES?: string
  /** Solo para pruebas locales: URL alternativa de la API. */
  ANTHROPIC_BASE_URL?: string
}

type Tipo = 'desayuno' | 'comida' | 'merienda' | 'cena'
const TIPOS: Tipo[] = ['desayuno', 'comida', 'merienda', 'cena']

interface IngredienteIn {
  id: string
  nombre: string
  unidad: 'g' | 'ml' | 'ud'
}
interface Peticion {
  ingredientes: IngredienteIn[]
  tipo: Tipo
  evitar?: string[]
  quitados?: string[]
  n?: number
}

interface RecetaOut {
  nombre: string
  tipo: Tipo
  prep: number
  coccion: number
  resumen: string
  ingredientes: { id: string; cantidad: number; opcional: boolean; nota: string }[]
  faltan: string[]
  pasos: { titulo: string; texto: string }[]
  fuente_titulo: string
  fuente_url: string
}

const MODELO = 'claude-opus-5-5'
const MAX_VUELTAS = 6

const ENTREGAR: BetaToolUnion = {
  name: 'entregar_recetas',
  description:
    'Entrega las recetas finales encontradas en internet. Llámala una sola vez, al terminar de buscar.',
  strict: true,
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['recetas'],
    properties: {
      recetas: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: [
            'nombre', 'tipo', 'prep', 'coccion', 'resumen', 'ingredientes',
            'faltan', 'pasos', 'fuente_titulo', 'fuente_url',
          ],
          properties: {
            nombre: { type: 'string', description: 'Nombre corto del plato, en español' },
            tipo: { type: 'string', enum: TIPOS },
            prep: { type: 'integer', description: 'Minutos de preparación' },
            coccion: { type: 'integer', description: 'Minutos de cocción (0 si no hay)' },
            resumen: { type: 'string', description: 'Una frase: qué es y cómo se hace' },
            ingredientes: {
              type: 'array',
              description: 'Solo ingredientes de la lista, con su id. Cantidades para UNA ración, en la unidad indicada.',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['id', 'cantidad', 'opcional', 'nota'],
                properties: {
                  id: { type: 'string' },
                  cantidad: { type: 'number' },
                  opcional: { type: 'boolean' },
                  nota: { type: 'string', description: 'Vacío o una aclaración breve (p. ej. "en dados")' },
                },
              },
            },
            faltan: {
              type: 'array',
              description: 'Ingredientes de la receta original que no están en la lista y se han quitado o sustituido',
              items: { type: 'string' },
            },
            pasos: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['titulo', 'texto'],
                properties: { titulo: { type: 'string' }, texto: { type: 'string' } },
              },
            },
            fuente_titulo: { type: 'string' },
            fuente_url: { type: 'string', description: 'URL exacta de un resultado de la búsqueda' },
          },
        },
      },
    },
  },
}

function cors(origen: string | null, env: Env): Record<string, string> {
  const permitidos = (env.ORIGENES ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const ok = origen && (permitidos.includes(origen) || permitidos.includes('*'))
  return {
    'Access-Control-Allow-Origin': ok ? origen : permitidos[0] ?? 'null',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Codigo',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
}

function json(body: unknown, status: number, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' },
  })
}

/** Compara textos en tiempo constante (para el código de acceso). */
function iguales(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a)
  const eb = new TextEncoder().encode(b)
  let d = ea.length ^ eb.length
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) d |= (ea[i] ?? 0) ^ (eb[i] ?? 0)
  return d === 0
}

function normUrl(u: string): string {
  try {
    const x = new URL(u)
    x.hash = ''
    for (const k of [...x.searchParams.keys()]) if (k.startsWith('utm_')) x.searchParams.delete(k)
    return (x.host.replace(/^www\./, '') + x.pathname.replace(/\/+$/, '') + x.search).toLowerCase()
  } catch {
    return ''
  }
}

/** URLs que han salido de verdad en los resultados de búsqueda (en cualquier bloque). */
function urlsVistas(contenido: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(contenido)) for (const x of contenido) urlsVistas(x, out)
  else if (contenido && typeof contenido === 'object') {
    const o = contenido as Record<string, unknown>
    if ((o.type === 'web_search_result' || o.type === 'web_search_result_location') && typeof o.url === 'string') {
      out.add(normUrl(o.url))
    }
    for (const v of Object.values(o)) if (v && typeof v === 'object') urlsVistas(v, out)
  }
  return out
}

export function validarPeticion(b: unknown): Peticion | string {
  if (!b || typeof b !== 'object') return 'Cuerpo vacío'
  const p = b as Record<string, unknown>
  if (!TIPOS.includes(p.tipo as Tipo)) return 'tipo debe ser desayuno, comida, merienda o cena'
  if (!Array.isArray(p.ingredientes) || p.ingredientes.length === 0) return 'Faltan ingredientes'
  if (p.ingredientes.length > 80) return 'Demasiados ingredientes'
  const ingredientes: IngredienteIn[] = []
  for (const i of p.ingredientes) {
    const x = i as Record<string, unknown>
    if (typeof x?.id !== 'string' || typeof x?.nombre !== 'string' || !['g', 'ml', 'ud'].includes(x?.unidad as string)) {
      return 'Ingrediente mal formado'
    }
    ingredientes.push({ id: x.id.slice(0, 60), nombre: x.nombre.slice(0, 80), unidad: x.unidad as IngredienteIn['unidad'] })
  }
  const lista = (v: unknown) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string').slice(0, 60).map((s) => s.slice(0, 80)) : [])
  const n = Math.min(4, Math.max(1, Math.round(Number(p.n) || 3)))
  return { ingredientes, tipo: p.tipo as Tipo, evitar: lista(p.evitar), quitados: lista(p.quitados), n }
}

function prompt(p: Peticion): string {
  const ings = p.ingredientes.map((i) => `- ${i.id}: ${i.nombre} (${i.unidad})`).join('\n')
  return [
    `Busca en internet ${p.n} recetas reales de ${p.tipo} que se puedan hacer con estos ingredientes (id: nombre (unidad)):`,
    ings,
    '',
    'Condiciones:',
    '- Recetas de webs de cocina reales, mejor en español. Cada receta debe salir de una página concreta que hayas visto en los resultados; pon su URL exacta en fuente_url.',
    '- Usa solo ingredientes de la lista, con su id. Sal, agua y pimienta se pueden usar si están en la lista; si no, no.',
    '- Si la receta original lleva algo que no está en la lista, quítalo o sustitúyelo por algo de la lista y anótalo en "faltan". Descarta la receta si lo que falta es lo principal del plato.',
    '- Cantidades para UNA ración de un adulto que entrena, en la unidad de cada ingrediente (g, ml o unidades). Ajusta las de la receta original a una ración.',
    '- Comida casera, barata y sencilla; mejor si tiene bastante proteína.',
    '- Pasos breves y claros, de 3 a 7, en español de España.',
    p.evitar?.length ? `- No repitas estos platos, que ya los tengo: ${p.evitar.join(', ')}.` : '',
    p.quitados?.length ? `- No quiero estos ingredientes: ${p.quitados.join(', ')}.` : '',
    '',
    'Cuando termines de buscar, llama a entregar_recetas con las recetas. No escribas la respuesta en texto.',
  ]
    .filter(Boolean)
    .join('\n')
}

export async function buscarRecetas(p: Peticion, env: Env) {
  const client = new Anthropic({
    apiKey: env.ANTHROPIC_API_KEY,
    ...(env.ANTHROPIC_BASE_URL ? { baseURL: env.ANTHROPIC_BASE_URL } : {}),
    maxRetries: 2,
    timeout: 170_000,
  })
  const messages: BetaMessageParam[] = [{ role: 'user', content: prompt(p) }]
  const tools: BetaToolUnion[] = [
    {
      type: 'web_search_20260318',
      name: 'web_search',
      max_uses: 5,
      user_location: { type: 'approximate', country: 'ES', timezone: 'Europe/Madrid' },
    },
    ENTREGAR,
  ]
  const vistas = new Set<string>()
  let insistido = false
  let uso = { input: 0, output: 0, busquedas: 0 }

  for (let vuelta = 0; vuelta < MAX_VUELTAS; vuelta++) {
    const r: BetaMessage = await client.beta.messages.create({
      model: MODELO,
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      tools,
      messages,
    })
    uso.input += r.usage.input_tokens + (r.usage.cache_read_input_tokens ?? 0) + (r.usage.cache_creation_input_tokens ?? 0)
    uso.output += r.usage.output_tokens
    uso.busquedas += r.usage.server_tool_use?.web_search_requests ?? 0
    urlsVistas(r.content, vistas)

    if (r.stop_reason === 'refusal') return { error: 'El modelo ha rechazado la petición.', uso }

    const entrega = r.content.find((b) => b.type === 'tool_use' && b.name === 'entregar_recetas')
    if (entrega && entrega.type === 'tool_use') {
      const recetas = ((entrega.input as { recetas?: RecetaOut[] }).recetas ?? []) as RecetaOut[]
      return { ...limpiar(recetas, p, vistas), uso }
    }

    messages.push({ role: 'assistant', content: r.content })
    if (r.stop_reason === 'pause_turn') continue
    if (r.stop_reason === 'max_tokens') return { error: 'La respuesta se ha cortado. Prueba otra vez.', uso }
    if (insistido) break
    insistido = true
    messages.push({ role: 'user', content: 'Llama ahora a entregar_recetas con las recetas que hayas encontrado.' })
  }
  return { error: 'No se han podido obtener recetas. Prueba otra vez.', uso }
}

/** Quita ids que no existen, recetas sin fuente comprobada y valores absurdos. */
export function limpiar(recetas: RecetaOut[], p: Peticion, vistas: Set<string>) {
  const ids = new Map(p.ingredientes.map((i) => [i.id, i]))
  const descartadas: { nombre: string; motivo: string }[] = []
  const ok: RecetaOut[] = []
  for (const r of recetas) {
    const url = (r.fuente_url ?? '').trim()
    if (!/^https?:\/\//.test(url) || !vistas.has(normUrl(url))) {
      descartadas.push({ nombre: r.nombre, motivo: 'El enlace no sale en los resultados de búsqueda' })
      continue
    }
    const faltan = [...(r.faltan ?? [])]
    const ingredientes = []
    for (const i of r.ingredientes ?? []) {
      const base = ids.get(i.id)
      if (!base) {
        faltan.push(i.id)
        continue
      }
      const max = base.unidad === 'ud' ? 12 : 1500
      if (!(i.cantidad > 0) || i.cantidad > max) continue
      ingredientes.push({ ...i, cantidad: Math.round(i.cantidad * 10) / 10 })
    }
    if (ingredientes.length === 0 || !(r.pasos?.length > 0)) {
      descartadas.push({ nombre: r.nombre, motivo: 'Sin ingredientes de tu lista' })
      continue
    }
    ok.push({
      ...r,
      tipo: TIPOS.includes(r.tipo) ? r.tipo : p.tipo,
      prep: Math.min(240, Math.max(0, Math.round(r.prep || 0))),
      coccion: Math.min(480, Math.max(0, Math.round(r.coccion || 0))),
      ingredientes,
      faltan: [...new Set(faltan)],
      fuente_url: url,
    })
  }
  return { recetas: ok, descartadas }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const h = cors(req.headers.get('Origin'), env)
    const url = new URL(req.url)
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h })
    if (url.pathname === '/' && req.method === 'GET') return json({ ok: true, servicio: 'recetas' }, 200, h)
    if (url.pathname !== '/recetas' || req.method !== 'POST') return json({ error: 'No encontrado' }, 404, h)

    if (!env.CODIGO_ACCESO || !iguales(req.headers.get('X-Codigo') ?? '', env.CODIGO_ACCESO)) {
      return json({ error: 'Código de acceso incorrecto' }, 401, h)
    }
    if (!env.ANTHROPIC_API_KEY) return json({ error: 'Falta ANTHROPIC_API_KEY en el servidor' }, 500, h)

    let body: unknown
    try {
      body = await req.json()
    } catch {
      return json({ error: 'JSON no válido' }, 400, h)
    }
    const p = validarPeticion(body)
    if (typeof p === 'string') return json({ error: p }, 400, h)

    try {
      const res = await buscarRecetas(p, env)
      return json(res, 'error' in res ? 502 : 200, h)
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) return json({ error: 'La clave de la API no es válida' }, 502, h)
      if (e instanceof Anthropic.RateLimitError) return json({ error: 'Límite de la API alcanzado. Espera un poco.' }, 429, h)
      if (e instanceof Anthropic.APIError) return json({ error: `Error de la API (${e.status ?? '?'}): ${e.message.slice(0, 200)}` }, 502, h)
      return json({ error: 'Error interno' }, 500, h)
    }
  },
}
