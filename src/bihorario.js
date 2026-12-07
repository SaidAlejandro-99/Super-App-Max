// Módulo 2 — Bi-horario.
// Reemplaza la hoja en papel PSS-FR-009. Un turno (fecha + turno + línea)
// tiene una hoja por referencia; cada hoja, bloques por operación con su meta;
// cada bloque, operarios; y cada operario, una casilla por hora.
// Decisiones de diseño: docs/BIHORARIO.md
//
// Los cambios se guardan primero en el equipo (cola en localStorage) y se
// envían a Supabase en orden; si no hay señal, se reintentan solos.
import * as corte from './corte.js'

let C = null            // contexto que entrega main.js
let el = null           // contenedor del módulo
const CAT = { cargado: false, turnos: [], causas: [], supervisores: [], operarios: [] }
let vista = 'lista'     // 'lista' | 'turno'
let fechaLista = hoyISO()
let T = null            // turno abierto: { turno, hojas, bloques, asig, regs: Map }
let hojaActual = null
// Bloques de operación contraídos (solo muestran los datos de la operación).
const colapsados = new Set((() => { try { return JSON.parse(localStorage.getItem('bh_colapsados') || '[]') } catch (e) { return [] } })())
function guardarColapsados() { try { localStorage.setItem('bh_colapsados', JSON.stringify([...colapsados])) } catch (e) {} }

export const LINEAS = [
  { v: 'CIRCULAR', t: 'Circular' }, { v: '4PANEL', t: '4 Panel' }, { v: 'UPANEL', t: 'U-panel' },
  { v: 'PANEL', t: 'Panel' }, { v: 'PORTASACOS', t: 'Portasacos' }, { v: 'CERROMATOSO', t: 'Cerro Matoso' },
  { v: 'CONTAINER', t: 'Container' }, { v: 'ALTERNAS', t: 'Líneas alternas' },
  { v: 'MANGUITA', t: 'Manguita' },
  { v: 'PRENSA', t: 'Prensa' }, { v: 'LINER', t: 'Liner' },
]
// Manguita es una línea aparte: las operarias trabajan para varios clientes a la vez, así que no
// van por referencia. Primero la persona y luego sus operaciones (cada una con la meta que pone
// el supervisor). El turno guarda todo en una sola hoja interna, sin código de cliente.
const esManguita = linea => linea === 'MANGUITA'
// Prensa, Liner y Manguita no llevan meta del turno ni unidades por código al cierre.
const sinMetaTurno = linea => esPT(linea) || esManguita(linea)
// Prensa y Liner (producto terminado) no usan hojas por referencia: cada persona
// anota lo que hizo y el tiempo que estuvo fuera del proceso. Metas por hora:
const PT_METAS = { PRENSA: [['pallet', 'Pallet', 125], ['bulto', 'Bulto', 60]], LINER: [['liner', 'Liner', 40]] }
const esPT = linea => !!PT_METAS[linea]
// Vista del turno: 'hojas' (por referencia) o 'general' (todo unido por operación).
let vistaTurno = 'hojas', verProyeccion = false
// Colores para distinguir la referencia (cliente) en la vista general.
// (Un poco más vivos que la paleta base, para que se distingan del verde de la app.)
const COLORES = ['#2fa36b', '#e09a1a', '#3b82c4', '#9b59b6', '#d9534f', '#17a2a8']
// Hojas que se ven como mapa (una sola tabla) en vez del detalle por operación.
const hojasMapa = new Set((() => { try { return JSON.parse(localStorage.getItem('bh_mapa') || '[]') } catch (e) { return [] } })())
function guardarMapa() { try { localStorage.setItem('bh_mapa', JSON.stringify([...hojasMapa])) } catch (e) {} }
const lineaTxt = v => (LINEAS.find(l => l.v === v) || { t: v }).t

/* ---------- utilidades ---------- */
function hoyISO() { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10) }
// crypto.randomUUID solo existe en https o localhost; desde el celular por la
// red local (http://192.168…) no está, así que se arma el UUID a mano.
const uid = () => {
  if (crypto.randomUUID) return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb']
function fechaTxt(iso) { const d = new Date(iso + 'T12:00:00'); return `${DIAS[d.getDay()]} ${d.getDate()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getFullYear()).slice(2)}` }
const hNum = t => +String(t).slice(0, 2)

// Horas del turno: inicio, cantidad de casillas y etiqueta de cada una.
// La etiqueta es la hora en que termina la casilla, como en la hoja de papel
// (turno de 6 a 18 → 7, 8, 9 … 6). El índice i es la hora que se guarda en bh_registros.
function slotsTurno(turno, fecha) {
  const def = CAT.turnos.find(t => t.codigo === turno); if (!def) return []
  const domingo = new Date(fecha + 'T12:00:00').getDay() === 0
  const ini = hNum(domingo && def.inicio_domingo ? def.inicio_domingo : def.inicio)
  const fin = hNum(def.fin)
  const n = ((fin - ini) + 24) % 24 || 24
  return Array.from({ length: n }, (_, i) => { const h = (ini + i + 1) % 24; return { i, label: String(h % 12 || 12), h } })
}
// Casillas que se muestran: los turnos de 12 h (4 y 5) no muestran la hora de
// almuerzo (turnos_def.descanso), salvo que ese turno ya tenga algo registrado ahí.
function horasTurno(turno, fecha, X = T) {
  const s = slotsTurno(turno, fecha)
  const def = CAT.turnos.find(t => t.codigo === turno)
  const d = def && def.descanso != null ? s.find(h => h.h === +def.descanso) : null
  if (!d) return s
  const usado = X && X.turno.turno === turno && X.turno.fecha === fecha && [...X.regs.values()].some(r => r.hora === d.i && horaRegistrada(r))
  return usado ? s : s.filter(h => h !== d)
}
function turnoTxt(codigo) {
  const d = CAT.turnos.find(t => t.codigo === codigo); if (!d) return codigo
  const f = t => { const h = hNum(t); return `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}` }
  return `Turno ${codigo} · ${f(d.inicio)}–${f(d.fin)}`
}
const supNombre = ced => { const s = CAT.supervisores.find(x => x.cedula === ced); return s ? nombreCorto(s.nombre) : '' }
// "MARTINEZ CANO ADEL" → "Adel Martinez"
function nombreCorto(n) {
  const p = String(n || '').toLowerCase().split(' ').filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1))
  if (p.length >= 3) return `${p[2]} ${p[0]}`
  return p.reverse().join(' ')
}
const opNombre = ced => { const o = CAT.operarios.find(x => x.cedula === ced); return o ? nombreCorto(o.nombre) : ced }
const causa = cod => CAT.causas.find(c => c.codigo === cod)

/* ---------- cola de sincronización ---------- */
// Nada de lo anotado se pierde en silencio:
// - sin red o con la sesión vencida, el cambio se queda en la cola y se reintenta;
// - si la base lo rechaza (permisos, turno cerrado…), pasa a la bandeja "No se guardaron",
//   que se ve en el chip de arriba hasta que alguien lo reintente o lo descarte.
const QKEY = 'bh_cola', RKEY = 'bh_rechazados'
const leer = k => { try { return JSON.parse(localStorage.getItem(k) || '[]') } catch (e) { return [] } }
let cola = leer(QKEY), rechazados = leer(RKEY)
let enviando = false, sinSesion = false, sinEspacio = false
function guardarLocal(k, v) {
  try { localStorage.setItem(k, JSON.stringify(v)); sinEspacio = false; return true }
  catch (e) {
    // El celular se quedó sin espacio: se borran las copias de turnos viejos y se intenta otra vez.
    limpiarCopias(true)
    try { localStorage.setItem(k, JSON.stringify(v)); sinEspacio = false; return true } catch (e2) { sinEspacio = true; return false }
  }
}
function guardarCola() { guardarLocal(QKEY, cola); pintarSync() }
function guardarRechazados() { guardarLocal(RKEY, rechazados); pintarSync() }
function pintarSync() {
  const s = document.getElementById('syncchip'); if (!s) return
  const partes = []
  if (rechazados.length) partes.push(`⚠ ${rechazados.length} sin guardar`)
  if (sinSesion && cola.length) partes.push(`Sesión vencida · ${cola.length} por enviar`)
  else if (cola.length) partes.push(navigator.onLine ? `Sincronizando ${cola.length}…` : `Sin señal · ${cola.length} por enviar`)
  if (sinEspacio) partes.push('⚠ Celular sin espacio')
  s.hidden = !partes.length
  s.textContent = partes.join(' · ')
  s.classList.toggle('alerta', !!(rechazados.length || sinSesion || sinEspacio))
  s.style.cursor = rechazados.length || sinSesion ? 'pointer' : ''
  s.title = rechazados.length ? 'Toca para ver lo que no se guardó' : sinSesion ? 'Toca para volver a entrar' : ''
}
const CONFLICTO = { bh_registros: 'asignacion_id,hora' }
const usuarioActual = () => { try { return C.userId ? C.userId() : null } catch (e) { return null } }
function encolar(tabla, tipo, datos) { cola.push({ tabla, tipo, datos, usuario: usuarioActual(), at: new Date().toISOString() }); guardarCola(); enviar() }
const textoError = err => ((err && (err.message || err.details || err.hint)) || '') + ''
const esDeRed = err => !navigator.onLine || /fetch|network|Load failed|timeout/i.test(textoError(err))
const esDeSesion = r => r.status === 401 || /jwt|token|not authenticated|session/i.test(textoError(r.error)) || r.error.code === 'PGRST301'
// Mensaje en español para el supervisor.
function explicar(r) {
  const t = textoError(r.error)
  if (r.status === 403 || r.error.code === '42501' || /row-level security|permission denied/i.test(t)) return 'La base no lo permitió: el turno ya está cerrado para edición o no tienes permiso.'
  if (r.error.code === '23503' || /foreign key/i.test(t)) return 'Falta algo de lo que depende (por ejemplo, la referencia u operación se borró).'
  if (r.error.code === '23514' || /check constraint/i.test(t)) return 'Un dato no tiene el formato permitido.'
  return 'La base rechazó el cambio (' + (t || 'error') + ').'
}
const TABLA_TXT = { bh_registros: 'casilla de una hora', bh_asignaciones: 'persona en una operación', bh_bloques: 'operación', bh_hojas: 'referencia', bh_turnos: 'datos del turno', bh_pt: 'producción de Prensa/Liner', bh_pt_personas: 'persona de Prensa/Liner', operarios: 'persona' }
async function enviar() {
  if (enviando) return
  enviando = true
  let refrescada = false
  try {
    while (cola.length) {
      const { tabla, tipo, datos, usuario } = cola[0]
      // Lo que anotó otro usuario en este celular no se envía a nombre de quien entró ahora.
      const yo = usuarioActual()
      if (usuario && yo && usuario !== yo) {
        rechazados.push({ ...cola[0], error: 'Lo anotó otro usuario en este celular. Que esa persona entre para enviarlo, o reintenta si es correcto.', rechazado_at: new Date().toISOString() })
        cola.shift(); guardarCola(); guardarRechazados(); continue
      }
      let r
      if (tipo === 'upsert') r = await C.supabase.from(tabla).upsert(datos, { onConflict: CONFLICTO[tabla] || 'id' })
      else if (tipo === 'update') r = await C.supabase.from(tabla).update(datos.set).match(datos.match)
      else r = await C.supabase.from(tabla).delete().match(datos)
      if (r.error) {
        if (esDeRed(r.error)) break
        if (esDeSesion(r)) {
          // Sesión vencida: se renueva una vez y se reintenta; si no se puede, el cambio espera en la cola.
          if (!refrescada) { refrescada = true; const { error } = await C.supabase.auth.refreshSession(); if (!error) continue }
          if (!sinSesion) C.toast('Tu sesión venció. Los cambios siguen guardados en este celular: vuelve a entrar para enviarlos.', 8000)
          sinSesion = true; break
        }
        console.error(tabla, r.error)
        rechazados.push({ ...cola[0], error: explicar(r), rechazado_at: new Date().toISOString() })
        guardarRechazados()
        C.toast(`No se guardó un cambio (${TABLA_TXT[tabla] || tabla}). Toca el aviso rojo de arriba para revisarlo.`, 8000)
      }
      sinSesion = false
      cola.shift(); guardarCola()
    }
  } finally { enviando = false; pintarSync() }
}
window.addEventListener('online', enviar)
setInterval(() => { if (cola.length) enviar() }, 20000)

// Bandeja "No se guardaron": reintentar o descartar cada cambio rechazado.
function modalRechazados() {
  if (!rechazados.length) { if (sinSesion) C.toast('Vuelve a entrar con tu correo para enviar los cambios pendientes.', 6000); return }
  const fecha = iso => new Date(iso).toLocaleString('es-CO', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
  const detalle = x => {
    const d = x.datos || {}
    if (x.tabla === 'bh_registros') return `${d.unidades != null ? d.unidades + ' und' : ''}${d.tm_causa ? ' · TM ' + d.tm_causa : ''}${x.tipo === 'delete' ? 'borrar casilla' : ''}`
    if (x.tabla === 'bh_bloques') return d.operacion || ''
    if (x.tabla === 'bh_hojas') return d.codigo || ''
    return x.tipo === 'delete' ? 'borrado' : ''
  }
  C.openModal(`<div id="rz-box"><h3>Cambios que no se guardaron</h3>
    <div class="hint" style="color:var(--muted);font-size:13px;margin-bottom:10px">La base rechazó estos cambios. Siguen aquí para que no se pierdan: reintenta (por ejemplo, después de que el admin reabra el turno) o descártalos si ya no aplican.</div>
    <div class="tablebox"><table><thead><tr><th>Cuándo</th><th>Qué</th><th>Por qué</th><th></th></tr></thead><tbody>
      ${rechazados.map((x, i) => `<tr><td class="muted" style="white-space:nowrap">${fecha(x.at || x.rechazado_at)}</td><td>${C.esc(TABLA_TXT[x.tabla] || x.tabla)}<div class="muted" style="font-size:12px">${C.esc(detalle(x))}</div></td><td style="font-size:12.5px">${C.esc(x.error)}</td>
        <td style="white-space:nowrap"><button class="btn sm go" data-rz="reintentar" data-i="${i}">Reintentar</button> <button class="btn sm ghost danger" data-rz="descartar" data-i="${i}">Descartar</button></td></tr>`).join('')}
    </tbody></table></div>
    <div class="modal-actions"><button class="btn ghost danger" data-rz="todo">Descartar todo</button><button class="btn go" data-rz="reintentarTodo">Reintentar todo</button><button class="btn ghost" data-act="closeModal">Cerrar</button></div></div>`, true)
  document.getElementById('rz-box').addEventListener('click', e => {
    const b = e.target.closest('[data-rz]'); if (!b) return
    const accion = b.dataset.rz, i = +b.dataset.i
    const volver = lista => { cola.push(...lista.map(({ error, rechazado_at, ...x }) => x)); guardarCola(); enviar() }
    if (accion === 'reintentar') volver(rechazados.splice(i, 1))
    else if (accion === 'descartar') rechazados.splice(i, 1)
    else if (accion === 'reintentarTodo') volver(rechazados.splice(0))
    else if (accion === 'todo') { if (!confirm('¿Descartar todos los cambios que no se guardaron? No se puede deshacer.')) return; rechazados.splice(0) }
    guardarRechazados(); C.closeModal()
    if (rechazados.length) modalRechazados()
    if (T) abrirTurno(T.turno.id)
  })
}

// Copias de turnos en el celular: se guardan para trabajar sin señal. Se borran las de
// turnos de hace más de 3 días que no tengan nada pendiente (o todas las viejas si falta espacio).
function limpiarCopias(urgente) {
  try {
    const pendientes = new Set(cola.map(x => x.datos && (x.datos.turno_id || (x.datos.match && x.datos.match.id) || x.datos.id)))
    const limite = new Date(); limite.setDate(limite.getDate() - (urgente ? 1 : 3))
    const lim = limite.toISOString().slice(0, 10)
    Object.keys(localStorage).filter(k => k.startsWith('bh_turno_')).forEach(k => {
      const id = k.slice(9)
      if (pendientes.has(id) || (T && T.turno.id === id)) return
      let fecha = ''; try { fecha = (JSON.parse(localStorage.getItem(k)).turno || {}).fecha || '' } catch (e) {}
      if (!fecha || fecha < lim) localStorage.removeItem(k)
    })
  } catch (e) {}
}
limpiarCopias(false)
// Al cerrar sesión: avisa si hay cambios sin enviar y borra del celular los datos personales
// (personal con cédulas y copias de turnos). Devuelve false si el usuario decide no salir.
export function antesDeSalir() {
  const n = cola.length + rechazados.length
  if (n && !confirm(`Hay ${n} cambio(s) del Bi-horario que aún no se han guardado en la base. Si sales, quedan en este celular y se enviarán cuando vuelvas a entrar con tu usuario. ¿Salir igual?`)) return false
  try {
    localStorage.removeItem('bh_cat')
    if (!n) Object.keys(localStorage).filter(k => k.startsWith('bh_turno_')).forEach(k => localStorage.removeItem(k))
  } catch (e) {}
  CAT.cargado = false; CAT.operarios = []; T = null
  return true
}

/* ---------- carga ---------- */
async function cargarCatalogos() {
  const s = C.supabase
  const [t, c, sp, op] = await Promise.all([
    s.from('turnos_def').select('*').order('orden'),
    s.from('causas_tm').select('*').order('orden'),
    s.from('supervisores').select('*').order('nombre'),
    s.from('operarios').select('cedula, nombre, linea, operacion_base, activo, grupo').order('nombre').range(0, 4999),
  ])
  const err = t.error || c.error || sp.error || op.error
  if (err) throw err
  // Sin sesión la base de datos devuelve listas vacías: eso no cuenta como cargado.
  if (!t.data.length) throw new Error('Catálogos vacíos: no hay sesión')
  CAT.turnos = t.data; CAT.causas = c.data; CAT.supervisores = sp.data; CAT.operarios = op.data
  CAT.cargado = true
  try { localStorage.setItem('bh_cat', JSON.stringify(CAT)) } catch (e) {}
}
async function asegurarCatalogos() {
  if (CAT.cargado) return
  try { await cargarCatalogos() } catch (e) {
    console.error(e)
    try { const copia = JSON.parse(localStorage.getItem('bh_cat') || '{}'); if (copia.turnos && copia.turnos.length) Object.assign(CAT, copia) } catch (_) {}
    if (!CAT.cargado) throw e
  }
}
export async function recargarOperarios() {
  const { data } = await C.supabase.from('operarios').select('cedula, nombre, linea, operacion_base, activo, grupo').order('nombre').range(0, 4999)
  if (data) CAT.operarios = data
  const sp = await C.supabase.from('supervisores').select('*').order('nombre')
  if (sp.data) CAT.supervisores = sp.data
}

async function cargarTurno(id) {
  const s = C.supabase
  try {
    const [tu, ho, bl, as, rg, pt, pp] = await Promise.all([
      s.from('bh_turnos').select('*').eq('id', id).single(),
      s.from('bh_hojas').select('*').eq('turno_id', id).order('orden'),
      s.from('bh_bloques').select('*').eq('turno_id', id).order('orden'),
      s.from('bh_asignaciones').select('*').eq('turno_id', id).order('orden'),
      todas(() => s.from('bh_registros').select('*').eq('turno_id', id), ['asignacion_id', 'hora']),
      s.from('bh_pt').select('*').eq('turno_id', id).order('created_at'),
      s.from('bh_pt_personas').select('*').eq('turno_id', id).order('orden'),
    ])
    const err = tu.error || ho.error || bl.error || as.error || rg.error || pt.error || pp.error
    if (err) throw err
    T = { turno: tu.data, hojas: ho.data, bloques: bl.data, asig: as.data, regs: new Map(), pt: pt.data, ptp: pp.data }
    rg.data.forEach(r => T.regs.set(r.asignacion_id + '|' + r.hora, r))
  } catch (e) {
    // Sin señal: se usa la última copia guardada en el equipo.
    const copia = leerCopia(id)
    if (!copia) throw e
    T = copia
    C.toast('Sin señal: mostrando la última copia guardada en este equipo.')
  }
  // Cambios que aún no han subido se aplican encima de lo descargado.
  cola.forEach(aplicarLocal)
  guardarCopia()
}
function guardarCopia() {
  if (!T) return
  if (!guardarLocal('bh_turno_' + T.turno.id, { ...T, regs: [...T.regs.values()] })) pintarSync()
}
function leerCopia(id) {
  try {
    const o = JSON.parse(localStorage.getItem('bh_turno_' + id) || 'null'); if (!o) return null
    const regs = new Map(); o.regs.forEach(r => regs.set(r.asignacion_id + '|' + r.hora, r))
    return { pt: [], ptp: [], ...o, regs }
  } catch (e) { return null }
}
function aplicarLocal({ tabla, tipo, datos }) {
  if (!T) return
  const lista = { bh_hojas: T.hojas, bh_bloques: T.bloques, bh_asignaciones: T.asig, bh_pt: T.pt, bh_pt_personas: T.ptp }[tabla]
  if (tabla === 'bh_registros') {
    if (datos.turno_id !== T.turno.id && !(datos.asignacion_id && T.asig.some(a => a.id === datos.asignacion_id))) return
    const k = datos.asignacion_id + '|' + datos.hora
    if (tipo === 'delete') T.regs.delete(k); else T.regs.set(k, { ...T.regs.get(k), ...datos })
  } else if (tabla === 'bh_turnos' && tipo === 'update' && datos.match.id === T.turno.id) {
    Object.assign(T.turno, datos.set)
  } else if (lista) {
    if (tipo === 'delete') {
      const i = lista.findIndex(x => x.id === datos.id); if (i >= 0) lista.splice(i, 1)
      // En la base el borrado es en cascada; aquí se replica para la pantalla.
      if (tabla === 'bh_hojas') T.bloques.filter(b => b.hoja_id === datos.id).forEach(b => aplicarLocal({ tabla: 'bh_bloques', tipo, datos: { id: b.id } }))
      if (tabla === 'bh_bloques') T.asig.filter(a => a.bloque_id === datos.id).forEach(a => aplicarLocal({ tabla: 'bh_asignaciones', tipo, datos: { id: a.id } }))
      if (tabla === 'bh_asignaciones') [...T.regs.keys()].filter(k => k.startsWith(datos.id + '|')).forEach(k => T.regs.delete(k))
    }
    else if (datos.turno_id === T.turno.id) { const i = lista.findIndex(x => x.id === datos.id); if (i >= 0) lista[i] = { ...lista[i], ...datos }; else lista.push({ ...datos }) }
  }
}
// Guarda un cambio: se aplica en pantalla, se guarda en el equipo y se encola.
function cambio(tabla, tipo, datos) {
  aplicarLocal({ tabla, tipo, datos })
  guardarCopia()
  encolar(tabla, tipo, datos)
}

/* ---------- permisos ---------- */
const esStaff = () => ['admin', 'supervisor'].includes(C.role())
function puedeEditar() {
  if (!T) return false
  if (C.role() === 'admin') return true
  if (!esStaff()) return false
  if (T.turno.estado === 'abierto') return true
  return T.turno.terminado_at && (Date.now() - new Date(T.turno.terminado_at).getTime()) < 2 * 864e5
}

/* ---------- cálculos ---------- */
// Meta por hora de una operación según el Módulo 1 (60 / minutos estándar).
function metaEstudio(codigo, operacion) {
  const filas = C.m1.tiemposOf(codigo).filter(r => r.op === operacion)
  const min = filas.reduce((s, r) => s + (+r.min || 0), 0)
  return filas.length && min > 0 ? Math.round((60 / min) * 10) / 10 : null
}
const reg = (asigId, h) => T && T.regs.get(asigId + '|' + h)
// Minutos disponibles de una hora: 60 menos el tiempo muerto que descuenta
// (pérdida o manualidad). La llegada tarde no descuenta: se castiga.
function minutosDisponibles(r) {
  if (!r) return 0
  const c = r.tm_causa && causa(r.tm_causa)
  const tm = c && c.tipo !== 'tardanza' ? (+r.tm_minutos || 0) : 0
  return Math.max(0, 60 - tm)
}
// Solo cuentan las horas que tienen algo registrado (unidades o novedad).
const horaRegistrada = r => r && (r.unidades != null || r.tm_causa)
// Las funciones de cálculo reciben el turno (X) para poder usarse también en
// las tarjetas de la lista, donde se calculan varios turnos a la vez.
const regX = (X, asigId, h) => X.regs.get(asigId + '|' + h)
// Operaciones con reglas especiales:
// - Revisión y Enhebre van en pareja: dos personas trabajan la misma pieza (una cantidad por hora
//   para las dos, misma eficiencia). Revisión además va por mesas del turno; Enhebre va en su hoja.
// - Patinador, soplado y perforación de bafles van con la meta de la línea: se califican al cierre.
// - Pie de máquina (acompaña al DD5) y Líder de manguita: eficiencia promedio del grupo que acompañan.
// - Manguita: subárea de la hoja; se agrega la persona y luego sus operaciones.
const PIE = 'Pie de máquina', LIDER = 'Líder manguita', MANGUITA = 'manguita'
const esRevision = n => /^revisi[oó]n$/i.test(n || '')
const esPareja = n => esRevision(n) || /^enhebre$/i.test(n || '')
const vaAlCierre = n => /^(patinador|soplado|perforaci[oó]n bafles)$/i.test(n || '')
// Bloques que no se anotan hora a hora (meta del turno o promedio del grupo).
const sinHoras = b => b.meta_origen === 'turno' || b.meta_origen === 'promedio'
const MAX_PERSONAS = b => b.pareja || b.operacion === PIE || b.operacion === LIDER ? 2 : Infinity
// Mesas de revisión (desde nov-2026): la revisión es del turno, no de una referencia. De 1 a 3 mesas,
// cada una en pareja, con su parte de la meta del turno. El bloque vive en una hoja (la base lo pide),
// pero se muestra aparte, en "Revisión del turno", en todas las hojas.
const esMesa = b => b.meta_origen === 'mesa'
const nombreBloque = b => esMesa(b) ? `${b.operacion} · Mesa ${b.mesa}` : b.operacion
const mesasDe = (X = T) => X.bloques.filter(esMesa).sort((a, b) => a.mesa - b.mesa)
const horasDelTurno = () => horasTurno(T.turno.turno, T.turno.fecha).length || 1
const metaHoraMesa = sacos => Math.round(sacos / horasDelTurno() * 10) / 10
// Eficiencia de un grupo en el turno: la del DD5 (ref = nombre de la operación) o la de manguita.
function efPromedio(X, ref) {
  let tot = 0, esp = 0
  X.bloques.filter(b => !sinHoras(b) && (ref === MANGUITA ? b.area === MANGUITA : b.operacion === ref && b.area !== MANGUITA)).forEach(b => {
    const r = resumenBloque(b, X); if (r.esperado) { tot += r.total; esp += r.esperado }
  })
  return esp ? tot / esp : null
}
const efEspecial = (b, X) => b.meta_origen === 'promedio' ? efPromedio(X, b.ref) : calificacionTurno(X)
const metaEspecialTxt = b => b.meta_origen === 'promedio' ? `promedio ${b.ref === MANGUITA ? 'de manguita' : 'del ' + b.ref}` : `del turno (${C.fmt0(T.turno.meta_turno || 0)})`
// Calificación de los que van con la meta de la línea: unidades reportadas al cerrar ÷ meta del turno.
function calificacionTurno(X) {
  const meta = +X.turno.meta_turno || 0
  const rep = X.hojas.filter(h => h.unidades_reportadas != null)
  if (!meta || X.turno.estado !== 'terminado' || !rep.length) return null
  return X.hojas.reduce((s, h) => s + (+h.unidades_reportadas || 0), 0) / meta
}
// Una persona puede pasar de una referencia u operación a otra dentro de la misma
// hora. Esa hora no se le cuenta dos veces: sus minutos se reparten entre lo que
// hizo según el tiempo estándar ganado en cada parte (unidades ÷ meta).
// Ej.: 10 de meta 20 y 8 de meta 18 en la misma hora → 0,5 + 0,44 = 94 %.
function dispReparto(X, a, i) {
  const r = regX(X, a.id, i)
  if (!horaRegistrada(r)) return 0
  const otras = X.asig.filter(o => o.cedula === a.cedula && o.id !== a.id).map(o => [o, regX(X, o.id, i)]).filter(([, g]) => horaRegistrada(g))
  if (!otras.length) return minutosDisponibles(r)
  const todas = [[a, r], ...otras]
  // El tiempo muerto de esa hora es uno solo para la persona (el mayor que se anotó).
  const tm = Math.max(...todas.map(([, g]) => { const c = g.tm_causa && causa(g.tm_causa); return c && c.tipo !== 'tardanza' ? (+g.tm_minutos || 0) : 0 }))
  const ganado = ([o, g]) => {
    const b = X.bloques.find(x => x.id === o.bloque_id)
    const m = b && !sinHoras(b) && b.meta_hora ? b.meta_hora * (+o.factor || 1) : null
    return m ? (+g.unidades || 0) / m : null
  }
  const w = todas.map(ganado), suma = w.reduce((s, v) => s + (v || 0), 0)
  const parte = w.every(v => v != null) && suma > 0 ? w[0] / suma : 1 / todas.length
  return Math.max(0, 60 - tm) * parte
}
function resumenAsig(a, bloque, X = T) {
  let total = 0, disp = 0
  const acum = []
  slotsTurno(X.turno.turno, X.turno.fecha).forEach(({ i }) => {
    const r = regX(X, a.id, i)
    if (horaRegistrada(r)) { total += +r.unidades || 0; disp += dispReparto(X, a, i) }
    acum.push(total)
  })
  if (sinHoras(bloque)) return { total, disp, acum, esperado: null, ef: efEspecial(bloque, X) }
  // Polivalencia: la meta se pondera con el factor que eligió el supervisor.
  const esperado = bloque.meta_hora ? bloque.meta_hora * (+a.factor || 1) * disp / 60 : null
  return { total, disp, acum, esperado, ef: esperado ? total / esperado : null }
}
function resumenBloque(b, X = T) {
  const horas = slotsTurno(X.turno.turno, X.turno.fecha)
  const asig = X.asig.filter(a => a.bloque_id === b.id).sort((p, q) => p.orden - q.orden)
  if (sinHoras(b)) return { asig, porHora: horas.map(() => 0), acum: horas.map(() => 0), total: 0, esperado: null, ef: efEspecial(b, X) }
  // En pareja cada persona lleva la cantidad de la pareja: lo de la operación es una sola vez.
  const uni = (a, i) => +(regX(X, a.id, i) || {}).unidades || 0
  const porHora = horas.map(({ i }) => b.pareja ? Math.max(0, ...asig.map(a => uni(a, i))) : asig.reduce((s, a) => s + uni(a, i), 0))
  let acc = 0; const acum = porHora.map(v => (acc += v))
  const res = asig.map(a => resumenAsig(a, b, X))
  const total = acc
  const esp = res.reduce((s, r) => s + (r.esperado || 0), 0)
  const esperado = b.pareja && res.length ? esp / res.length : esp
  return { asig, porHora, acum, total, esperado, ef: esperado ? total / esperado : null }
}
// Todo el turno agrupado por operación, sin importar la referencia (vista
// general, tarjetas de la lista y proyección al cierre).
function resumenOperaciones(X = T) {
  // Los arreglos por hora van por índice i (todas las casillas); "horas" son las que se muestran.
  const slots = slotsTurno(X.turno.turno, X.turno.fecha)
  const horas = horasTurno(X.turno.turno, X.turno.fecha, X)
  const ordenHoja = new Map(X.hojas.map((h, i) => [h.id, h.orden ?? i]))
  const bloques = [...X.bloques].sort((a, b) => (ordenHoja.get(a.hoja_id) - ordenHoja.get(b.hoja_id)) || (a.orden - b.orden))
  const ops = new Map()
  bloques.forEach(b => {
    const r = resumenBloque(b, X)
    // Lo de manguita va aparte de las operaciones de la línea.
    const nombre = (b.area === MANGUITA && b.operacion !== LIDER ? 'Manguita · ' : '') + nombreBloque(b)
    let o = ops.get(nombre)
    if (!o) { o = { operacion: nombre, porHora: slots.map(() => 0), hojasHora: slots.map(() => new Set()), personas: new Set(), esperado: 0, conMeta: false, turnoMeta: false, efFija: null }; ops.set(nombre, o) }
    // Las mesas de revisión son de todo el turno: no se pintan con el color de una referencia.
    slots.forEach(({ i }) => { if (r.porHora[i]) { o.porHora[i] += r.porHora[i]; if (!esMesa(b)) o.hojasHora[i].add(b.hoja_id) } })
    r.asig.forEach(a => o.personas.add(a.cedula))
    if (sinHoras(b)) { o.turnoMeta = true; o.efFija = r.ef }
    else if (r.esperado) { o.esperado += r.esperado; o.conMeta = true }
  })
  const lista = [...ops.values()].map(o => {
    let acc = 0; const acum = o.porHora.map(v => (acc += v))
    const conDato = o.porHora.map((v, i) => v ? i : -1).filter(i => i >= 0)
    const ultima = conDato.length ? conDato[conDato.length - 1] : -1
    // Proyección: promedio de las horas que sí tuvieron producción en esta operación,
    // por las horas que faltan del turno.
    const prom = conDato.length ? acc / conDato.length : 0
    const proyeccion = ultima >= 0 ? Math.round(acc + prom * horas.filter(h => h.i > ultima).length) : null
    const ef = o.turnoMeta ? o.efFija : (o.conMeta && o.esperado ? acc / o.esperado : null)
    return { ...o, acum, total: acc, ultima, prom, proyeccion, ef }
  })
  return { horas, lista }
}
// Operaciones que marcan cuántos sacos van, según la línea.
const CLAVES = { CIRCULAR: ['Pegue tapa', 'Pegue solapa', 'Pegue reata', 'DD5'] }
const clavesDe = linea => CLAVES[linea] || ['Pegue tapa', 'Pegue solapa']
const esSalida = op => /^pegue (tapa|solapa)$/i.test(op)
const pct = v => v == null ? '—' : Math.round(v * 100) + '%'
// Más de 150 % casi siempre es una cantidad o una meta mal escrita: se marca con ⚠ para revisarla.
const efClase = v => v == null ? '' : v > 1.5 ? 'ef-ok ef-raro' : v >= 0.95 ? 'ef-ok' : v >= 0.8 ? 'ef-med' : 'ef-bajo'

/* ---------- entrada del módulo ---------- */
export function init(ctx) {
  C = ctx
  el = document.getElementById('mod-bh')
  el.addEventListener('click', onClick)
  const chip = document.getElementById('syncchip')
  if (chip) chip.addEventListener('click', modalRechazados)
  pintarSync()
}
// Al iniciar sesión se vuelven a pedir los catálogos (supervisores, turnos, personal).
// También se envía lo que quedó pendiente (por ejemplo, si la sesión había vencido).
export function alEntrar() { CAT.cargado = false; sinSesion = false; pintarSync(); if (cola.length) setTimeout(enviar, 500) }
export async function show() {
  el.innerHTML = '<div class="loading">Cargando Bi-horario…</div>'
  try { await asegurarCatalogos() } catch (e) { el.innerHTML = '<div class="empty">No se pudo cargar el Bi-horario. Revisa la conexión.</div>'; return }
  enviar()
  if (vista === 'turno' && T) await abrirTurno(T.turno.id)
  else await pintarLista()
}
export function onM1Ready() { if (vista === 'turno' && T) pintarTurno() }

/* ---------- vista: lista de turnos ---------- */
// Trae todo lo de los turnos de una fecha para armar el resumen de cada tarjeta.
// La base entrega como máximo 1000 filas por consulta: se pide por páginas hasta traer todo.
// (Orden fijo para que las páginas no se crucen; bh_registros no tiene id: su llave es asignación + hora.)
async function todas(armar, orden = ['id']) {
  const out = []
  for (let desde = 0; ; desde += 1000) {
    let q = armar(); orden.forEach(c => { q = q.order(c) })
    const { data, error } = await q.range(desde, desde + 999)
    if (error) return { error }
    out.push(...data); if (data.length < 1000) return { data: out }
  }
}
async function cargarDia(turnos) {
  const ids = turnos.map(t => t.id); if (!ids.length) return new Map()
  const s = C.supabase
  const [ho, bl, as, rg, pt, pp] = await Promise.all([
    todas(() => s.from('bh_hojas').select('*').in('turno_id', ids)),
    todas(() => s.from('bh_bloques').select('*').in('turno_id', ids)),
    todas(() => s.from('bh_asignaciones').select('*').in('turno_id', ids)),
    todas(() => s.from('bh_registros').select('asignacion_id, hora, turno_id, unidades, tm_causa, tm_minutos').in('turno_id', ids), ['asignacion_id', 'hora']),
    todas(() => s.from('bh_pt').select('*').in('turno_id', ids)),
    todas(() => s.from('bh_pt_personas').select('*').in('turno_id', ids)),
  ])
  if (ho.error || bl.error || as.error || rg.error || pt.error || pp.error) {
    C.toast('No se pudieron traer todos los datos del día. Revisa la señal y vuelve a intentar.', 6000)
    return new Map()
  }
  const m = new Map()
  turnos.forEach(t => m.set(t.id, { turno: t, hojas: ho.data.filter(x => x.turno_id === t.id), bloques: bl.data.filter(x => x.turno_id === t.id), asig: as.data.filter(x => x.turno_id === t.id), regs: new Map(),
    pt: pt.data.filter(x => x.turno_id === t.id), ptp: pp.data.filter(x => x.turno_id === t.id) }))
  rg.data.forEach(r => { const X = m.get(r.turno_id); if (X) X.regs.set(r.asignacion_id + '|' + r.hora, r) })
  return m
}
// Datos que resumen un turno (tarjetas y Vista general del día).
function datosTurno(X) {
  if (esPT(X.turno.linea)) { const r = resumenPT(X); return { pt: r, ef: r.ef, personas: r.personas.length, tm: r.fuera } }
  const { horas, lista } = resumenOperaciones(X)
  let esp = 0, tot = 0
  lista.forEach(o => { if (!o.turnoMeta && o.conMeta) { esp += o.esperado; tot += o.total } })
  let tm = 0; const porCausa = {}
  // Tiempo muerto de la línea: en cada hora y causa se toma el mayor (no se suma por persona).
  const porHora = new Map()
  X.regs.forEach(r => { const c = r.tm_causa && causa(r.tm_causa); if (c && c.tipo === 'perdida') { const k = r.hora + '|' + c.codigo; porHora.set(k, Math.max(porHora.get(k) || 0, +r.tm_minutos || 0)) } })
  porHora.forEach((m, k) => { const cod = k.split('|')[1]; tm += m; porCausa[cod] = (porCausa[cod] || 0) + m })
  const top = Object.entries(porCausa).sort((a, b) => b[1] - a[1])[0]
  const conGente = lista.filter(o => o.personas.size && o.total > 0 && !o.turnoMeta)
  const cuello = conGente.length > 1 ? conGente.reduce((m, o) => o.total < m.total ? o : m) : null
  const fabricado = X.hojas.some(h => h.unidades_reportadas != null) ? X.hojas.reduce((s, h) => s + (+h.unidades_reportadas || 0), 0) : null
  const salida = lista.filter(o => esSalida(o.operacion)).reduce((s, o) => s + o.total, 0)
  return { horas, lista, ef: esp ? tot / esp : null, tm, top, cuello, fabricado, salida, meta: +X.turno.meta_turno || 0, personas: new Set(X.asig.map(a => a.cedula)).size }
}
const tmTxt = d => d.tm ? `${d.tm} min${d.top ? ' · ' + (d.top[0] === '411' ? 'DM' : d.top[0] === '425' ? 'FM' : d.top[0]) : ''}` : '0'
function resumenTarjeta(X) {
  const d = datosTurno(X), t = X.turno
  // Turno cerrado: lo fabricado va resaltado.
  if (d.pt) {
    const total = d.pt.personas.reduce((s, p) => s + p.cantidad, 0)
    return `${t.estado === 'terminado' ? `<div class="bh-card-fab"><small>${t.linea === 'PRENSA' ? 'Prensado' : 'Enlainado'}</small><b>${C.fmt0(total)}</b></div>` : ''}
    <div class="bh-card-kpis"><span>${d.personas} pers.</span><span>Efic. <b class="${efClase(d.ef)}">${pct(d.ef)}</b></span><span>Fuera ${d.tm ? d.tm + ' min' : '0'}</span></div>`
  }
  return `${t.estado === 'terminado' && d.fabricado != null ? `<div class="bh-card-fab"><small>Fabricado</small><b>${C.fmt0(d.fabricado)}</b>${d.meta ? `<span>de ${C.fmt0(d.meta)} · <b class="${efClase(d.fabricado / d.meta)}">${Math.round(100 * d.fabricado / d.meta)}%</b></span>` : ''}</div>` : ''}
    <div class="bh-card-kpis"><span>${d.personas} pers.</span><span>Efic. <b class="${efClase(d.ef)}">${pct(d.ef)}</b></span><span>TM ${tmTxt(d)}</span></div>
    ${d.cuello && t.estado === 'abierto' ? `<div class="bh-card-cuello">Cuello: ${C.esc(d.cuello.operacion)} (${C.fmt0(d.cuello.total)})</div>` : ''}`
}

// La lista tiene tres vistas: turnos por línea, Vista general del día, Personas (eficiencia del día) y Pedidos.
let vistaLista = 'turnos', filtroEstado = 'todos', viejosAbiertos = []
const filtroPers = { linea: '', sup: '', orden: 'mejor' }
const ordenLinea = l => { const i = LINEAS.findIndex(x => x.v === l); return i < 0 ? 99 : i }
const ordenTurno = c => (CAT.turnos.find(t => t.codigo === c) || { orden: 99 }).orden
function porLinea(turnos) {
  const m = new Map()
  ;[...turnos].sort((a, b) => ordenLinea(a.linea) - ordenLinea(b.linea) || ordenTurno(a.turno) - ordenTurno(b.turno)).forEach(t => { if (!m.has(t.linea)) m.set(t.linea, []); m.get(t.linea).push(t) })
  return [...m.entries()]
}

// Calidad solo consulta pedidos (trazabilidad y liberación): no ve turnos, personas ni eficiencias.
const esCalidad = () => C.role() === 'calidad'
async function pintarLista() {
  vista = 'lista'; T = null; vistaTurno = 'hojas'
  if (esCalidad()) vistaLista = 'pedidos'
  el.innerHTML = '<div class="loading">Cargando…</div>'
  const s = C.supabase
  let turnos = [], error = null
  // Turnos, Vista general y Personas muestran los turnos de la fecha escogida.
  if (vistaLista !== 'pedidos' && vistaLista !== 'corte') {
    const r = await s.from('bh_turnos').select('*').eq('fecha', fechaLista).order('created_at'); turnos = r.data || []; error = r.error
  }
  const dia = await cargarDia(turnos)
  const yo = (C.perfil() || {}).supervisor_cedula
  let pendientes = []
  if (esStaff()) { try { pendientes = await turnosSinTerminar(C.role() === 'admin' ? null : yo) } catch (e) { pendientes = [] } }
  const cuerpoPedidos = vistaLista === 'pedidos' ? await pintarPedidos() : ''
  const tabs = [['turnos', 'Turnos'], ['planta', 'Vista general del día'], ['personas', 'Personas'], ['corte', 'Corte de componentes'], ['pedidos', 'Pedidos']]
  const esCorte = vistaLista === 'corte'
  el.innerHTML = `
  <div class="bh-head">
    <div><h2>Bi-horario</h2><div class="hint">${esCorte ? 'Corte de componentes: lo que hizo cada máquina en cada turno.' : vistaLista === 'planta' ? 'Todos los turnos del día, por línea, cada operación hora a hora.' : vistaLista === 'personas' ? 'La eficiencia de cada operario en los turnos del día.' : vistaLista === 'pedidos' ? 'Todo lo que se ha fabricado de un pedido.' : 'Los turnos del día, ordenados por línea.'}</div></div>
    <div class="controls" style="margin:0">
      ${vistaLista !== 'pedidos' && !esCorte ? `<input type="date" id="bh-fecha" value="${fechaLista}">` : ''}
      ${esStaff() && !esCorte ? '<button class="btn go" data-a="nuevoTurno">+ Abrir turno</button>' : ''}
    </div>
  </div>
  ${esCalidad() ? '' : `<nav class="tabs" style="position:static;margin:0 0 14px;border-radius:10px;border:1px solid var(--line)">
    ${tabs.map(([v, txt]) => `<button aria-selected="${vistaLista === v}" data-a="vistaLista" data-v="${v}">${txt}</button>`).join('')}
  </nav>`}
  ${error ? '<div class="banner">Sin señal: no se pudo traer la lista de turnos.</div>' : ''}
  ${C.role() !== 'admin' ? avisoPendientes(pendientes, true) : ''}
  ${esCorte ? '<div id="ct-app"></div>' : vistaLista === 'pedidos' ? cuerpoPedidos : vistaLista === 'planta' ? pintarPlanta(turnos, dia) : vistaLista === 'personas' ? pintarPersonasDia(turnos, dia) : pintarTurnosPorLinea(turnos, dia)}
  ${C.role() === 'admin' ? resumenPendientesAdmin(pendientes) : ''}`
  if (esCorte) corte.pintar(document.getElementById('ct-app'), C)
  const f = document.getElementById('bh-fecha'); if (f) f.addEventListener('change', e => { fechaLista = e.target.value || hoyISO(); pintarLista() })
  const bp = document.getElementById('bh-ped'); if (bp) {
    const buscar = () => { pedidoBuscado = bp.value.trim(); pintarLista() }
    bp.addEventListener('keydown', e => { if (e.key === 'Enter') buscar() })
    document.getElementById('bh-ped-ok').addEventListener('click', buscar)
  }
  // Filtro de la lista de pedidos: se aplica al escribir, sin perder el cursor.
  const pf = document.getElementById('bh-pedf'); if (pf) {
    let espera = null
    pf.addEventListener('input', () => { clearTimeout(espera); espera = setTimeout(async () => {
      textoPed = pf.value; const pos = pf.selectionStart; await pintarLista()
      const n = document.getElementById('bh-pedf'); if (n) { n.focus(); n.setSelectionRange(pos, pos) }
    }, 350) })
  }
  el.querySelectorAll('[data-filtro]').forEach(x => x.addEventListener('change', e => { filtroPers[x.dataset.filtro] = e.target.value; pintarLista() }))
}

function pintarTurnosPorLinea(turnos, dia) {
  const abiertos = turnos.filter(t => t.estado === 'abierto').length
  const lista = turnos.filter(t => filtroEstado === 'todos' || (filtroEstado === 'curso' ? t.estado === 'abierto' : t.estado === 'terminado'))
  const chips = [['todos', `Todos (${turnos.length})`], ['curso', `En curso (${abiertos})`], ['terminados', `Terminados (${turnos.length - abiertos})`]]
  return `
  <div class="bh-chips" style="margin-bottom:12px">${chips.map(([v, t]) => `<button class="bh-chip ${filtroEstado === v ? 'on' : ''}" data-a="filtroEstado" data-v="${v}">${t}</button>`).join('')}</div>
  ${porLinea(lista).map(([linea, ts]) => `
  <div class="bh-linea">
    <div class="bh-linea-t">${C.esc(lineaTxt(linea))}</div>
    <div class="bh-linea-cards">${ts.map(t => `
      <button class="bh-card ${t.estado === 'abierto' ? 'abierto' : ''}" data-a="abrir" data-id="${t.id}">
        <div class="bh-card-top"><b>${C.esc(turnoTxt(t.turno))}</b><span class="pill ${t.estado === 'abierto' ? 'si' : 'man'}">${t.estado === 'abierto' ? 'En curso' : 'Terminado'}</span></div>
        <div class="muted" style="font-size:12.5px">${C.esc([supNombre(t.supervisor_cedula), supNombre(t.supervisor2_cedula)].filter(Boolean).join(' · ') || 'Sin supervisor')}</div>
        ${dia.has(t.id) ? resumenTarjeta(dia.get(t.id)) : ''}
      </button>`).join('')}</div>
  </div>`).join('') || `<div class="empty">No hay turnos ${filtroEstado === 'curso' ? 'en curso' : filtroEstado === 'terminados' ? 'terminados' : ''} el ${fechaTxt(fechaLista)}.</div>`}`
}

// Vista general del día: todos los turnos de la fecha, por línea, cada operación hora a hora.
function pintarPlanta(turnos, dia) {
  const aviso = ''
  if (!turnos.length) return `<div class="empty">No hay turnos el ${fechaTxt(fechaLista)}.</div>`
  const todos = turnos.map(t => dia.get(t.id)).filter(Boolean)
  let esp = 0, tot = 0
  todos.forEach(X => { if (!esPT(X.turno.linea)) resumenOperaciones(X).lista.forEach(o => { if (!o.turnoMeta && o.conMeta) { esp += o.esperado; tot += o.total } }) })
  return `
  <div class="grid kpis" style="margin-bottom:12px">
    <div class="kpi"><div class="label">Turnos</div><div class="value">${turnos.length}</div><div class="sub">${turnos.filter(t => t.estado === 'abierto').length} en curso</div></div>
    <div class="kpi"><div class="label">Personas</div><div class="value">${new Set(todos.flatMap(X => esPT(X.turno.linea) ? (X.ptp || []).map(p => p.cedula) : X.asig.map(a => a.cedula))).size}</div></div>
    <div class="kpi"><div class="label">Eficiencia de la planta</div><div class="value ${efClase(esp ? tot / esp : null)}">${pct(esp ? tot / esp : null)}</div></div>
  </div>
  ${porLinea(turnos).map(([linea, ts]) => ts.map(t => {
    const X = dia.get(t.id); if (!X) return ''
    const d = datosTurno(X)
    const cab = `<div class="bh-planta-h" data-a="abrir" data-id="${t.id}" title="Abrir el turno">
      <div><b>${C.esc(lineaTxt(linea))}</b> · ${C.esc(turnoTxt(t.turno))} <span class="muted">· ${C.esc(supNombre(t.supervisor_cedula) || 'Sin supervisor')}</span> <span class="pill ${t.estado === 'abierto' ? 'si' : 'man'}">${t.estado === 'abierto' ? 'En curso' : 'Terminado'}</span></div>
      <div class="bh-planta-k"><span>Efic. <b class="${efClase(d.ef)}">${pct(d.ef)}</b></span><span>${d.personas} pers.</span><span>${d.pt ? 'Fuera ' + (d.tm || 0) + ' min' : 'TM ' + tmTxt(d)}</span><span class="linkish">Abrir →</span></div></div>`
    if (d.pt) return `<div class="section bh-planta">${cab}
      <div class="tablebox"><table><thead><tr><th>Persona</th><th class="num">Hizo</th><th class="num">En el proceso</th><th class="num">Efic.</th></tr></thead><tbody>
      ${d.pt.personas.map(p => `<tr><td><span class="bh-nombre" data-a="verMarcador" data-c="${C.esc(p.cedula)}">${C.esc(opNombre(p.cedula))}</span></td><td class="num">${C.fmt0(p.cantidad)}</td><td class="num">${C.fmt(p.proceso / 60, 1)} h</td><td class="num ${efClase(p.ef)}">${pct(p.ef)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Sin personas.</td></tr>'}
      </tbody></table></div></div>`
    // Igual que la vista general del turno: cada operación hora por hora, con el acumulado
    // y el color de la referencia trabajada en cada hora.
    const colorHoja = new Map(X.hojas.map((h, k) => [h.id, COLORES[k % COLORES.length]]))
    const filas = d.lista.map(o => ({ ...o, personas: o.personas.size, cuello: d.cuello && d.cuello.operacion === o.operacion }))
    return `<div class="section bh-planta">${cab}
      ${X.hojas.some(h => h.codigo) ? `<div class="bh-leyenda" style="margin-bottom:6px">${X.hojas.filter(h => h.codigo).map(h => `<span><i style="background:${colorHoja.get(h.id)}"></i>${C.esc(h.codigo)} · ${C.esc(C.m1.codeInfo(h.codigo).cliente || '')}</span>`).join('')}</div>` : ''}
      ${filas.length ? tablaMapa(filas, d.horas, colorHoja, false) : '<div class="empty">Aún no hay operaciones.</div>'}</div>`
  }).join('')).join('')}${aviso}`
}

// Personas: la eficiencia de cada operario en todos los turnos del día.
// Se suma en minutos: tiempo estándar de lo que hizo ÷ tiempo que tuvo disponible.
function pintarPersonasDia(turnos, dia) {
  const m = new Map()
  const get = (ced, t) => {
    let p = m.get(ced)
    if (!p) { p = { cedula: ced, lineas: new Set(), sups: new Set(), ops: [], total: 0, ganado: 0, disp: 0, horas: new Set() }; m.set(ced, p) }
    p.lineas.add(t.linea); if (t.supervisor_cedula) p.sups.add(t.supervisor_cedula)
    return p
  }
  turnos.forEach(t => {
    const X = dia.get(t.id); if (!X) return
    if (esPT(t.linea)) {
      resumenPT(X).personas.forEach(r => {
        const p = get(r.cedula, t)
        p.ops.push({ op: lineaTxt(t.linea), ef: r.ef }); p.total += r.cantidad; p.ganado += r.std; p.disp += r.proceso
        for (let k = 0; k < Math.round(r.proceso / 60); k++) p.horas.add(t.id + '|pt' + k)
      })
      return
    }
    const slots = slotsTurno(t.turno, t.fecha)
    X.asig.forEach(a => {
      const b = X.bloques.find(x => x.id === a.bloque_id); if (!b) return
      const r = resumenAsig(a, b, X), p = get(a.cedula, t)
      slots.forEach(h => { if (horaRegistrada(regX(X, a.id, h.i))) p.horas.add(t.id + '|' + h.i) })
      p.ops.push({ op: b.operacion, ef: r.ef, turnoMeta: sinHoras(b) })
      p.total += r.total
      if (r.esperado) { p.ganado += r.total / r.esperado * r.disp; p.disp += r.disp }
      else if (sinHoras(b) && r.ef != null) (p.especiales = p.especiales || []).push(r.ef)
    })
  })
  // Quien solo tiene operaciones al cierre o por promedio toma esa eficiencia.
  const prom = v => v && v.length ? v.reduce((s, x) => s + x, 0) / v.length : null
  const todas = [...m.values()].map(p => ({ ...p, ef: p.disp ? p.ganado / p.disp : prom(p.especiales) }))
  const lineas = [...new Set(todas.flatMap(p => [...p.lineas]))].sort((a, b) => ordenLinea(a) - ordenLinea(b))
  const sups = [...new Set(todas.flatMap(p => [...p.sups]))]
  const lista = todas.filter(p => (!filtroPers.linea || p.lineas.has(filtroPers.linea)) && (!filtroPers.sup || p.sups.has(filtroPers.sup)))
    .sort((a, b) => filtroPers.orden === 'peor' ? (a.ef ?? 9) - (b.ef ?? 9) : filtroPers.orden === 'nombre' ? opNombre(a.cedula).localeCompare(opNombre(b.cedula)) : (b.ef ?? -1) - (a.ef ?? -1))
  const conEf = lista.filter(p => p.disp)
  const efG = conEf.length ? conEf.reduce((s, p) => s + p.ganado, 0) / conEf.reduce((s, p) => s + p.disp, 0) : null
  return `
  <div class="controls">
    <select data-filtro="linea"><option value="">Todas las líneas</option>${lineas.map(l => `<option value="${C.esc(l)}" ${l === filtroPers.linea ? 'selected' : ''}>${C.esc(lineaTxt(l))}</option>`).join('')}</select>
    <select data-filtro="sup"><option value="">Todos los supervisores</option>${sups.map(c => `<option value="${C.esc(c)}" ${c === filtroPers.sup ? 'selected' : ''}>${C.esc(supNombre(c))}</option>`).join('')}</select>
    <select data-filtro="orden"><option value="mejor" ${filtroPers.orden === 'mejor' ? 'selected' : ''}>De mejor a peor</option><option value="peor" ${filtroPers.orden === 'peor' ? 'selected' : ''}>De peor a mejor</option><option value="nombre" ${filtroPers.orden === 'nombre' ? 'selected' : ''}>Por nombre</option></select>
  </div>
  <div class="grid kpis" style="margin-bottom:12px">
    <div class="kpi"><div class="label">Personas</div><div class="value">${lista.length}</div></div>
    <div class="kpi"><div class="label">Eficiencia del grupo</div><div class="value ${efClase(efG)}">${pct(efG)}</div></div>
    <div class="kpi"><div class="label">En 90 % o más</div><div class="value">${lista.filter(p => p.ef != null && p.ef >= 0.9).length}<small style="font-size:14px;color:var(--muted)"> / ${lista.length}</small></div></div>
  </div>
  <div class="section" style="padding:10px"><div class="tablebox"><table class="bh-pers">
    <thead><tr><th>#</th><th>Operario</th><th>Línea</th><th>Operaciones</th><th class="num">Horas</th><th class="num">Producido</th><th>Eficiencia</th></tr></thead>
    <tbody>${lista.map((p, k) => `<tr>
      <td class="muted">${k + 1}</td>
      <td><span class="bh-nombre" data-a="verMarcador" data-c="${C.esc(p.cedula)}" title="Abrir Mi Marcador">${C.esc(opNombre(p.cedula))}</span><div class="muted" style="font-size:11px">${C.esc([...p.sups].map(supNombre).join(' · '))}</div></td>
      <td class="muted">${C.esc([...p.lineas].map(lineaTxt).join(', '))}</td>
      <td>${p.ops.map(o => `<span class="bh-pop">${C.esc(o.op)} <b class="${efClase(o.ef)}">${o.turnoMeta && o.ef == null ? 'al cierre' : pct(o.ef)}</b></span>`).join('')}</td>
      <td class="num">${p.horas.size}</td><td class="num"><b>${C.fmt0(p.total)}</b></td>
      <td><div class="bh-efbar"><i class="${efClase(p.ef)}" style="width:${Math.min(100, Math.round((p.ef || 0) * 100))}%"></i><b class="${efClase(p.ef)}">${pct(p.ef)}</b></div></td></tr>`).join('') || '<tr><td colspan="7" class="empty">No hay personas en los turnos de este día.</td></tr>'}</tbody>
  </table></div>
  <div class="count">Eficiencia del día: lo que hizo cada persona frente a su meta, en el tiempo que tuvo disponible, sumando todos sus turnos y operaciones. Toca el nombre para abrir su Mi Marcador.</div></div>`
}

/* ---------- vista Pedidos: todo lo fabricado de un pedido ---------- */
// Cuenta las referencias que se agregaron con ese pedido. Las que se agregaron antes
// (sin pedido anotado) se suman si tienen el mismo código, marcadas como "por código".
// Fabricado = solo lo reportado al terminar el turno en las líneas principales
// (Alternas, Prensa y Liner no cuentan). El lote del pedido (9705-1) no importa.
const LINEAS_PEDIDO = ['PANEL', 'CIRCULAR', '4PANEL', 'UPANEL']
const numPedido = p => String(p || '').split('-')[0].trim()
let pedidoBuscado = '', filtroPed = 'curso', textoPed = ''
// Resumen por pedido calculado en la base (pedidos_resumen): pedido, fabricado al cierre,
// enlainado (Liner) y prensado (Prensa). Cada registro cuenta para un solo pedido.
// (Se guarda 1 minuto para que filtrar o entrar y salir de un pedido no lo vuelva a pedir.)
let RESUMEN_PED = null
async function resumenPedidos() {
  if (RESUMEN_PED && Date.now() - RESUMEN_PED.at < 60000) return RESUMEN_PED.data
  const { data, error } = await C.supabase.rpc('pedidos_resumen')
  if (error) return null
  RESUMEN_PED = { at: Date.now(), data: data || [] }
  return RESUMEN_PED.data
}
// En curso: tiene un turno abierto o se trabajó en los últimos 7 días y no se ha completado.
function estadoPedido(r) {
  const hace7 = new Date(); hace7.setDate(hace7.getDate() - 7)
  if (+r.cantidad > 0 && +r.fabricado >= +r.cantidad) return 'completo'
  return r.en_proceso || (r.ultima && r.ultima >= hace7.toISOString().slice(0, 10)) ? 'curso' : 'quieto'
}
const ESTADO_PED = { curso: ['si', 'En curso'], completo: ['man', 'Completo'], quieto: ['inc', 'Sin movimiento'] }
async function listaPedidos() {
  const res = await resumenPedidos()
  if (!res) return '<div class="empty">No se pudo traer el resumen de pedidos. Revisa la señal y vuelve a intentar.</div>'
  const filas = res.map(r => ({ ...r, estado: estadoPedido(r) }))
  const curso = filas.filter(r => r.estado === 'curso'), anteriores = filas.filter(r => r.estado !== 'curso')
  const t = textoPed.trim().toLowerCase()
  const lista = (filtroPed === 'curso' ? curso : filtroPed === 'anteriores' ? anteriores : filas)
    .filter(r => !t || `${r.pedido} ${r.cliente} ${r.codigo} ${r.referencia}`.toLowerCase().includes(t))
    .sort((a, b) => String(b.ultima || '').localeCompare(String(a.ultima || '')) || b.pedido.localeCompare(a.pedido))
  const n = v => +v || 0
  const barra = r => { const p = n(r.cantidad) ? Math.min(1, n(r.fabricado) / n(r.cantidad)) : 0; return `<div class="bh-efbar"><i class="${p >= 1 ? 'ef-ok' : p >= 0.5 ? 'ef-med' : 'ef-bajo'}" style="width:${Math.round(p * 100)}%"></i><b>${n(r.cantidad) ? Math.round(100 * n(r.fabricado) / n(r.cantidad)) + '%' : '—'}</b></div>` }
  const tot = k => lista.reduce((s, r) => s + n(r[k]), 0)
  return `
  <div class="controls" style="margin:6px 0 10px">
    <div class="bh-chips">${[['curso', `En curso (${curso.length})`], ['anteriores', `Anteriores (${anteriores.length})`], ['todos', `Todos (${filas.length})`]]
      .map(([v, txt]) => `<button type="button" class="bh-chip ${filtroPed === v ? 'on' : ''}" data-a="filtroPed" data-v="${v}">${txt}</button>`).join('')}</div>
    <input class="search" type="search" id="bh-pedf" placeholder="Filtrar por cliente, código o pedido…" value="${C.esc(textoPed)}" style="max-width:300px">
  </div>
  <div class="section" style="padding:10px"><div class="tablebox"><table class="bh-pedidos">
    <thead><tr><th>Pedido</th><th>Cliente</th><th>Código</th><th class="num">Pedido (und)</th><th class="num">Fabricado</th><th>Avance</th><th class="num">Enlainado</th><th class="num">Prensado</th><th>Último mov.</th><th>Estado</th></tr></thead>
    <tbody>${lista.map(r => `<tr class="linkish" data-a="verPedido" data-p="${C.esc(r.pedido)}" title="Ver el pedido completo">
      <td class="mono"><b>${C.esc(r.pedido)}</b></td><td>${C.esc(r.cliente || '')}</td><td class="mono" style="font-size:12px">${C.esc(r.codigo || '')}</td>
      <td class="num">${C.fmt0(n(r.cantidad))}</td><td class="num"><b>${C.fmt0(n(r.fabricado))}</b></td><td style="min-width:110px">${barra(r)}</td>
      <td class="num">${n(r.enlainado) ? C.fmt0(n(r.enlainado)) : '<span class="muted">—</span>'}</td>
      <td class="num">${n(r.prensado) ? `${C.fmt0(n(r.prensado))}<div class="muted" style="font-size:11px">${[n(r.prensa_pallet) ? C.fmt0(n(r.prensa_pallet)) + ' pallet' : '', n(r.prensa_bulto) ? C.fmt0(n(r.prensa_bulto)) + ' bulto' : ''].filter(Boolean).join(' · ')}</div>` : '<span class="muted">—</span>'}</td>
      <td class="muted" style="white-space:nowrap">${r.ultima ? fechaTxt(r.ultima) : '—'}</td>
      <td><span class="pill ${ESTADO_PED[r.estado][0]}">${ESTADO_PED[r.estado][1]}</span>${r.en_proceso ? '<div class="muted" style="font-size:11px">turno abierto</div>' : ''}</td></tr>`).join('')
      || `<tr><td colspan="10" class="empty">${t ? 'Ningún pedido coincide con el filtro.' : 'No hay pedidos en este grupo.'}</td></tr>`}</tbody>
    ${lista.length ? `<tfoot><tr><td colspan="3"><b>Total (${lista.length})</b></td><td class="num">${C.fmt0(tot('cantidad'))}</td><td class="num"><b>${C.fmt0(tot('fabricado'))}</b></td><td></td><td class="num">${C.fmt0(tot('enlainado'))}</td><td class="num">${C.fmt0(tot('prensado'))}</td><td colspan="2"></td></tr></tfoot>` : ''}
  </table></div>
  <div class="count">Fabricado: lo reportado al terminar el turno en Panel, Circular, 4 Panel y U-panel. Enlainado (Liner) y prensado (Prensa): sacos anotados con el código del pedido en sus fechas; si dos pedidos tienen el mismo código, cada registro cuenta para uno solo (el que se estaba fabricando y entrega primero). En curso: turno abierto o movimiento en los últimos 7 días sin completar. Toca un pedido para ver el detalle.</div></div>`
}
async function pintarPedidos() {
  const q = numPedido(pedidoBuscado)
  const buscador = `<div class="controls"><input class="search" type="search" id="bh-ped" inputmode="numeric" placeholder="Número de pedido (ej: 8868)" value="${C.esc(q)}" style="max-width:260px"><button class="btn go" id="bh-ped-ok">Buscar</button>
    ${q ? '<button class="btn ghost" data-a="volverPedidos">← Todos los pedidos</button>' : ''}</div>`
  if (!/^\d{3,}/.test(q)) return buscador + await listaPedidos()
  await cargarPedidos()
  const resumen = ((await resumenPedidos()) || []).filter(r => r.pedido === q)
  const peds = PEDIDOS.filter(x => numPedido(x.pedido || x.planeador) === q || numPedido(x.planeador) === q)
  const codigos = [...new Set(peds.map(p => p.codigo))]
  const s = C.supabase
  const [a, b] = await Promise.all([
    s.from('bh_hojas').select('*').like('pedido', q + '%'),
    codigos.length ? s.from('bh_hojas').select('*').is('pedido', null).in('codigo', codigos) : Promise.resolve({ data: [] }),
  ])
  let hojas = [...(a.data || []).filter(h => numPedido(h.pedido) === q).map(h => ({ ...h, via: 'pedido' })), ...(b.data || []).map(h => ({ ...h, via: 'codigo' }))]
  if (!hojas.length && !peds.length) return buscador + `<div class="empty">No encontramos el pedido <b>${C.esc(q)}</b> ni referencias del Bi-horario con ese pedido.</div>`
  const ids = [...new Set(hojas.map(h => h.turno_id))]
  const { data: ts } = ids.length ? await s.from('bh_turnos').select('*').in('id', ids) : { data: [] }
  // Por código solo cuenta lo fabricado en las fechas del pedido: desde 30 días antes de
  // recibirlo hasta 7 días después de la entrega (así no se suma producción de otro pedido).
  const dentro = t => peds.some(p => {
    const d = (f, n) => { const x = new Date(f + 'T12:00:00'); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10) }
    return (!p.recibido || t.fecha >= d(p.recibido, -30)) && (!p.entrega || t.fecha <= d(p.entrega, 7))
  })
  const turnoDe = new Map((ts || []).map(t => [t.id, t]))
  hojas = hojas.filter(h => { const t = turnoDe.get(h.turno_id); return t && LINEAS_PEDIDO.includes(t.linea) && (h.via === 'pedido' || dentro(t)) })
  const dia = await cargarDia([...new Set(hojas.map(h => h.turno_id))].map(id => turnoDe.get(id)))
  const filas = hojas.map(h => {
    const X = dia.get(h.turno_id); if (!X) return null
    let esp = 0, tot = 0
    X.bloques.filter(x => x.hoja_id === h.id).forEach(x => { const r = resumenBloque(x, X); if (!sinHoras(x) && r.esperado) { esp += r.esperado; tot += r.total } })
    const cerrado = X.turno.estado === 'terminado' && h.unidades_reportadas != null
    return { h, t: X.turno, cerrado, ef: esp ? tot / esp : null, cuenta: cerrado ? +h.unidades_reportadas : 0 }
  }).filter(Boolean).sort((x, y) => x.t.fecha.localeCompare(y.t.fecha) || ordenTurno(x.t.turno) - ordenTurno(y.t.turno))
  const total = filas.reduce((sum, f) => sum + f.cuenta, 0)
  // Datos del pedido por código (los lotes se suman).
  const porCodigo = new Map()
  peds.forEach(p => {
    const k = p.codigo || '—', o = porCodigo.get(k) || { ...p, cantidad: 0, saldo: null }
    o.cantidad += +p.cantidad || 0
    if (p.saldo != null) o.saldo = (o.saldo || 0) + +p.saldo
    if ((p.referencia || '').length > (o.referencia || '').length) o.referencia = p.referencia
    if (p.entrega && (!o.entrega || p.entrega > o.entrega)) o.entrega = p.entrega
    porCodigo.set(k, o)
  })
  const pedido = peds.reduce((sum, p) => sum + (+p.cantidad || 0), 0)
  const fechaCorta = f => f ? fechaTxt(f) : '—'
  return buscador + `
  ${peds.length ? [...porCodigo.values()].map(p => `<div class="section bh-pedido">
    <div class="bh-pedido-head"><div><small>Pedido</small><b class="mono">${C.esc(q)}</b></div><div><small>Unidades</small><b>${C.fmt0(p.cantidad)}</b></div></div>
    <div class="bh-pedido-grid">
      <div><small>Cliente</small>${C.esc(p.cliente || '—')}</div>
      <div><small>Código</small><span class="mono">${C.esc(p.codigo || '—')}</span></div>
      <div><small>Entrega</small>${fechaCorta(p.entrega)}</div>
      <div><small>Saldo</small>${p.saldo != null ? C.fmt0(p.saldo) : '—'}</div>
      <div class="full"><small>Descripción</small>${C.esc(p.referencia || C.m1.codeInfo(p.codigo).descripcion || '—')}</div>
    </div></div>`).join('')
    : `<div class="hint">El pedido <b>${C.esc(q)}</b> no está en los pedidos cargados; se muestra lo que se anotó con ese número.</div>`}
  <div class="grid kpis" style="margin:10px 0 12px">
    <div class="kpi good"><div class="label">Fabricado</div><div class="value">${C.fmt0(total)}</div><div class="sub">${pedido ? `de ${C.fmt0(pedido)} · ${Math.round(100 * total / pedido)}%` : ''}</div></div>
    <div class="kpi"><div class="label">Pendiente</div><div class="value">${pedido ? C.fmt0(Math.max(0, pedido - total)) : '—'}</div></div>
    <div class="kpi"><div class="label">Enlainado (Liner)</div><div class="value">${C.fmt0(resumen.reduce((s, r) => s + (+r.enlainado || 0), 0))}</div><div class="sub">${pedido ? 'de ' + C.fmt0(pedido) : ''}</div></div>
    <div class="kpi"><div class="label">Prensado (Prensa)</div><div class="value">${C.fmt0(resumen.reduce((s, r) => s + (+r.prensado || 0), 0))}</div>
      <div class="sub">${[['prensa_pallet', 'pallet'], ['prensa_bulto', 'bulto']].map(([k, t]) => { const v = resumen.reduce((s, r) => s + (+r[k] || 0), 0); return v ? `${C.fmt0(v)} ${t}` : '' }).filter(Boolean).join(' · ')}</div></div>
    <div class="kpi"><div class="label">Turnos</div><div class="value">${new Set(filas.map(f => f.t.id)).size}</div></div>
  </div>
  <div class="section" style="padding:10px"><div class="tablebox"><table>
    <thead><tr><th>Fecha</th><th>Turno</th><th>Línea</th><th>Supervisor</th><th>Referencia</th><th class="num">Fabricado</th>${esCalidad() ? '' : '<th class="num">Efic.</th>'}</tr></thead>
    <tbody>${filas.map(f => `<tr ${esCalidad() ? '' : `class="linkish" data-a="abrir" data-id="${f.t.id}" title="Abrir el turno"`}>
      <td>${fechaTxt(f.t.fecha)}</td><td>${C.esc(f.t.turno)}</td><td>${C.esc(lineaTxt(f.t.linea))}</td><td class="muted">${C.esc(supNombre(f.t.supervisor_cedula))}</td>
      <td class="mono" style="font-size:12px">${C.esc(f.h.codigo)}${f.h.via === 'codigo' ? ' <span class="pill man" title="Se agregó sin pedido: se cuenta por tener el mismo código">por código</span>' : ''}</td>
      <td class="num">${f.cerrado ? `<b>${C.fmt0(f.cuenta)}</b>` : '<span class="muted" style="font-size:11px">en curso</span>'}</td>
      ${esCalidad() ? '' : `<td class="num ${efClase(f.ef)}">${pct(f.ef)}</td>`}</tr>`).join('') || '<tr><td colspan="7" class="empty">Todavía no se ha fabricado nada de este pedido en las líneas principales.</td></tr>'}</tbody>
  </table></div>
  <div class="count">Fabricado: solo lo que se reportó al terminar cada turno en Panel, Circular, 4 Panel y U-panel (Líneas alternas, Prensa y Liner no cuentan). Los turnos en curso suman cuando se terminan.${esCalidad() ? '' : ' Toca una fila para abrir el turno.'}</div></div>`
}

/* ---------- turnos sin terminar ---------- */
// Un turno queda "sin terminar" si ya pasó su hora de salida y sigue en curso.
function finTurno(t) {
  const def = CAT.turnos.find(d => d.codigo === t.turno); if (!def) return null
  const fin = new Date(`${t.fecha}T${String(def.fin).slice(0, 5)}:00`)
  if (hNum(def.fin) <= hNum(def.inicio)) fin.setDate(fin.getDate() + 1)   // turnos de noche terminan al otro día
  return fin
}
// Del supervisor que se indique; sin cédula (admin), los de todos.
async function turnosSinTerminar(cedula) {
  const { data } = await C.supabase.from('bh_turnos').select('*').eq('estado', 'abierto').order('fecha')
  const ahora = Date.now()
  return (data || []).filter(t => { const f = finTurno(t); return f && f.getTime() < ahora })
    .filter(t => !cedula || t.supervisor_cedula === cedula || t.supervisor2_cedula === cedula)
}
const MSG_RAPIDO = 'Es rápido: solo escribe lo que se fabricó y dale <b>Terminar</b>.'
const listaPendientes = (ts, conSup) => ts.map(t => `<button class="btn sm" data-a="abrir" data-id="${t.id}">${C.esc(lineaTxt(t.linea))} · T${C.esc(t.turno)} · ${fechaTxt(t.fecha)}${conSup ? ` · <span class="muted">${C.esc(supNombre(t.supervisor_cedula) || 'sin supervisor')}</span>` : ''}</button>`).join(' ')
function avisoPendientes(ts, propios) {
  if (!ts.length) return ''
  return `<div class="banner bh-pend"><b>${propios ? `Tienes ${ts.length} turno${ts.length > 1 ? 's' : ''} sin terminar` : `Hay ${ts.length} turno${ts.length > 1 ? 's' : ''} sin terminar`}.</b> ${MSG_RAPIDO}
    <div class="controls" style="margin:8px 0 0">${listaPendientes(ts, !propios)}</div></div>`
}

// Para el admin: un resumen corto al final (cuántos y de quién), que se abre al tocarlo.
function resumenPendientesAdmin(ts) {
  if (!ts.length) return ''
  const porSup = new Map()
  ts.forEach(t => { const k = supNombre(t.supervisor_cedula) || 'Sin supervisor'; porSup.set(k, (porSup.get(k) || 0) + 1) })
  return `<details class="bh-pend-res"><summary><b>${ts.length}</b> turno${ts.length > 1 ? 's' : ''} sin terminar · ${[...porSup.entries()].sort((a, b) => b[1] - a[1]).map(([n, c]) => `${C.esc(n)} ${c}`).join(' · ')}</summary>
    <div class="controls" style="margin:8px 0 0">${listaPendientes(ts, true)}</div></details>`
}

function modalNuevoTurno() {
  const p = C.perfil() || {}
  const sups = CAT.supervisores.filter(s => s.activo)
  const opt = (sel) => `<option value="">—</option>` + sups.map(s => `<option value="${C.esc(s.cedula)}" ${s.cedula === sel ? 'selected' : ''}>${C.esc(nombreCorto(s.nombre))}</option>`).join('')
  C.openModal(`<h3>Abrir turno</h3>
    <div class="field"><label>Fecha (los turnos de noche llevan la fecha en que inician)</label><input type="date" id="nt-fecha" value="${fechaLista}"></div>
    <div class="field"><label>Turno</label><select id="nt-turno">${CAT.turnos.map(t => `<option value="${C.esc(t.codigo)}">${C.esc(turnoTxt(t.codigo))}</option>`).join('')}</select></div>
    <div class="field"><label>Línea</label><select id="nt-linea">${LINEAS.map(l => `<option value="${l.v}">${l.t}</option>`).join('')}</select></div>
    <div class="field"><label>Supervisor</label><select id="nt-sup">${opt(p.supervisor_cedula)}</select></div>
    <div class="field"><label>Segundo supervisor (opcional)</label><select id="nt-sup2">${opt('')}</select></div>
    <div class="field" id="nt-metabox"><label>Meta del turno (sacos de la línea)</label><input type="number" id="nt-meta" inputmode="numeric" min="1" step="1" placeholder="Ej: 300"></div>
    <div class="modal-actions"><button class="btn ghost" data-act="closeModal">Cancelar</button><button class="btn go" id="nt-ok">Abrir</button></div>`)
  // Prensa y Liner se miden por persona con su meta fija: no llevan meta del turno.
  const linSel = document.getElementById('nt-linea')
  linSel.addEventListener('change', () => { document.getElementById('nt-metabox').hidden = sinMetaTurno(linSel.value) })
  document.getElementById('nt-ok').addEventListener('click', async () => {
    const fila = {
      id: uid(), fecha: document.getElementById('nt-fecha').value || hoyISO(),
      turno: document.getElementById('nt-turno').value, linea: document.getElementById('nt-linea').value,
      supervisor_cedula: document.getElementById('nt-sup').value || null,
      supervisor2_cedula: document.getElementById('nt-sup2').value || null,
      meta_turno: +document.getElementById('nt-meta').value || null,
    }
    if (!fila.supervisor_cedula) { C.toast('Elige el supervisor.'); return }
    if (sinMetaTurno(fila.linea)) fila.meta_turno = null
    else if (!fila.meta_turno || fila.meta_turno <= 0) { C.toast('Escribe la meta del turno.'); return }
    // Si ese turno ya existe (lo abrió otro supervisor), se abre el mismo.
    const { data: ya } = await C.supabase.from('bh_turnos').select('id').match({ fecha: fila.fecha, turno: fila.turno, linea: fila.linea }).maybeSingle()
    if (ya) { C.closeModal(); C.toast('Ese turno ya estaba abierto: te llevo a él.'); fechaLista = fila.fecha; await abrirTurno(ya.id); return }
    const abrir = () => {
      C.closeModal()
      T = { turno: { ...fila, estado: 'abierto', observaciones: '' }, hojas: [], bloques: [], asig: [], regs: new Map(), pt: [], ptp: [] }
      fechaLista = fila.fecha
      encolar('bh_turnos', 'upsert', fila)
      vista = 'turno'; vistaTurno = 'hojas'; hojaActual = null; guardarCopia(); pintarTurno()
      if (esPT(fila.linea)) modalPersonasPT(); else if (esManguita(fila.linea)) modalManguita(); else modalReferencia()
    }
    let pend = []
    try { pend = await turnosSinTerminar(fila.supervisor_cedula) } catch (e) { pend = [] }
    if (!pend.length) return abrir()
    C.openModal(`<h3>Antes de abrir este turno</h3>
      <div class="hint" style="color:var(--muted);font-size:13.5px;line-height:1.5;margin-bottom:10px"><b>${C.esc(supNombre(fila.supervisor_cedula))}</b>, tienes <b>${pend.length} turno${pend.length > 1 ? 's' : ''} sin terminar</b>. ${MSG_RAPIDO}</div>
      <div class="controls" style="margin:0 0 6px">${listaPendientes(pend)}</div>
      <div class="modal-actions"><button class="btn ghost" id="nt-igual">Abrir igual</button></div>`)
    document.getElementById('nt-igual').addEventListener('click', abrir)
    // Los botones de cada turno usan data-a="abrir"; el modal está fuera del módulo, así que se atienden aquí.
    document.querySelectorAll('.modal [data-a="abrir"]').forEach(x => x.addEventListener('click', async () => { C.closeModal(); await abrirTurno(x.dataset.id) }))
  })
}

/* ---------- vista: turno ---------- */
async function abrirTurno(id) {
  el.innerHTML = '<div class="loading">Abriendo turno…</div>'
  try { await cargarTurno(id) } catch (e) { console.error(e); C.toast('No se pudo abrir el turno.'); return pintarLista() }
  if (vista !== 'turno') vistaTurno = 'hojas'
  vista = 'turno'
  if (!T.hojas.some(h => h.id === hojaActual)) hojaActual = T.hojas[0] ? T.hojas[0].id : null
  pintarTurno()
}

function pintarTurno() {
  if (!T) return pintarLista()
  const t = T.turno, ed = puedeEditar()
  if (!T.hojas.some(h => h.id === hojaActual)) hojaActual = T.hojas[0] ? T.hojas[0].id : null
  const hoja = T.hojas.find(h => h.id === hojaActual)
  el.innerHTML = `
  <div class="bh-head">
    <div>
      <button class="btn ghost sm" data-a="volver">← Turnos</button>
      <h2 style="margin-top:8px">${C.esc(lineaTxt(t.linea))} · ${C.esc(turnoTxt(t.turno))}</h2>
      <div class="hint">${fechaTxt(t.fecha)} · ${C.esc([supNombre(t.supervisor_cedula), supNombre(t.supervisor2_cedula)].filter(Boolean).join(' y '))}
        · <span class="pill ${t.estado === 'abierto' ? 'si' : 'man'}">${t.estado === 'abierto' ? 'En curso' : 'Terminado'}</span>
        ${!ed ? ' · <b>solo lectura</b>' : ''}</div>
    </div>
    <div class="controls" style="margin:0">
      ${ed && t.estado === 'abierto' ? '<button class="btn go" data-a="terminar">✓ Terminar Bi-horario</button>' : ''}
      ${ed && t.estado === 'terminado' ? '<button class="btn" data-a="terminar">Editar cierre</button>' : ''}
      ${ed ? '<button class="btn ghost" data-a="editarTurno">✎ Editar turno</button>' : ''}
      ${C.role() === 'admin' ? '<button class="btn ghost danger" data-a="eliminarTurno">Eliminar turno</button>' : ''}
    </div>
  </div>
  ${esPT(t.linea) ? pintarPT(ed) + (t.observaciones ? `<div class="section"><h2>Observaciones</h2><div style="white-space:pre-wrap">${C.esc(t.observaciones)}</div></div>` : '')
    : esManguita(t.linea) ? pintarTurnoManguita(ed) + (t.observaciones ? `<div class="section"><h2>Observaciones</h2><div style="white-space:pre-wrap">${C.esc(t.observaciones)}</div></div>` : '') : `
  <div class="bh-meta-turno">
    <span>Meta del turno: <b>${t.meta_turno ? C.fmt0(t.meta_turno) : '—'}</b> sacos</span>
    ${ed ? '<button class="btn sm ghost" data-a="metaTurno">✎</button>' : ''}
    ${t.estado === 'terminado' && T.hojas.some(h => h.unidades_reportadas != null) ? `<span>· Fabricado: <b>${C.fmt0(T.hojas.reduce((s, h) => s + (+h.unidades_reportadas || 0), 0))}</b>${calificacionTurno(T) != null ? ` (<b class="${efClase(calificacionTurno(T))}">${pct(calificacionTurno(T))}</b>)` : ''}</span>` : ''}
  </div>
  <div class="bh-hojas">
    ${T.hojas.length ? `<button class="bh-hoja vista ${vistaTurno === 'general' ? 'on' : ''}" data-a="vistaGeneral"><b>▦ Vista general</b><span>Todo el turno por operación</span></button>` : ''}
    ${T.asig.length ? `<button class="bh-hoja vista ${vistaTurno === 'personas' ? 'on' : ''}" data-a="vistaPersonas"><b>% Eficiencia por persona</b><span>Cómo va cada operario</span></button>` : ''}
    ${T.hojas.map((h, i) => { const c = C.m1.codeInfo(h.codigo); return `<button class="bh-hoja ref ${vistaTurno === 'hojas' && h.id === hojaActual ? 'on' : ''}" data-a="hoja" data-id="${h.id}" style="--hc:${COLORES[i % COLORES.length]}"><b class="mono">${C.esc(h.codigo)}</b><span>${C.esc(c.cliente || '')}</span>${h.pedido ? `<em class="bh-tab-ped">Pedido ${C.esc(h.pedido)}</em>` : ''}</button>` }).join('')}
    ${ed ? '<button class="bh-hoja add" data-a="referencia">+ Referencia</button>' : ''}
  </div>
  ${vistaTurno === 'personas' && T.asig.length ? pintarPersonas()
    : vistaTurno === 'general' && T.hojas.length ? pintarGeneral()
    : hoja ? pintarHoja(hoja, ed) : `<div class="empty">${ed ? 'Agrega la referencia (código del saco) que se va a trabajar.' : 'Este turno no tiene referencias.'}</div>`}
  ${t.observaciones ? `<div class="section"><h2>Observaciones</h2><div style="white-space:pre-wrap">${C.esc(t.observaciones)}</div></div>` : ''}`}`
}

/* ---------- Prensa y Liner (producto terminado) ---------- */
// Minutos de trabajo que lleva el turno: todo el turno si ya terminó; si está
// abierto, hasta ahora (sin contar la hora de almuerzo de los turnos de 12 h).
function minutosTurno(X) {
  const slots = slotsTurno(X.turno.turno, X.turno.fecha), horas = horasTurno(X.turno.turno, X.turno.fecha, X)
  const total = horas.length * 60
  const def = CAT.turnos.find(t => t.codigo === X.turno.turno)
  if (X.turno.estado !== 'abierto' || !def) return total
  const domingo = new Date(X.turno.fecha + 'T12:00:00').getDay() === 0
  const ini = String(domingo && def.inicio_domingo ? def.inicio_domingo : def.inicio)
  const inicio = new Date(`${X.turno.fecha}T${ini.slice(0, 5)}:00`)
  let pasados = (Date.now() - inicio.getTime()) / 60000
  const almuerzo = slots.length > horas.length ? slots.find(s => !horas.includes(s)) : null
  if (almuerzo) pasados = pasados > (almuerzo.i + 1) * 60 ? pasados - 60 : Math.min(pasados, almuerzo.i * 60)
  return Math.max(0, Math.min(total, Math.round(pasados)))
}
// Eficiencia por persona = tiempo estándar de lo que hizo ÷ tiempo que estuvo en el proceso.
function resumenPT(X) {
  const minTurno = minutosTurno(X)
  const personas = [...(X.ptp || [])].sort((a, b) => a.orden - b.orden).map(p => {
    const prod = (X.pt || []).filter(r => r.cedula === p.cedula)
    const std = prod.reduce((s, r) => s + (+r.cantidad || 0) / +r.meta_hora * 60, 0)
    const proceso = Math.max(0, minTurno - (+p.min_fuera || 0))
    return { ...p, prod, std, proceso, cantidad: prod.reduce((s, r) => s + (+r.cantidad || 0), 0), ef: proceso ? std / proceso : null }
  })
  const porTipo = (PT_METAS[X.turno.linea] || []).map(([v, t, meta]) => ({ v, t, meta, cantidad: (X.pt || []).filter(r => r.presentacion === v).reduce((s, r) => s + (+r.cantidad || 0), 0) })).filter(p => p.cantidad)
  const std = personas.reduce((s, p) => s + p.std, 0), proceso = personas.reduce((s, p) => s + p.proceso, 0)
  return { minTurno, personas, porTipo, ef: proceso ? std / proceso : null, fuera: personas.reduce((s, p) => s + (+p.min_fuera || 0), 0) }
}
const horasTxt = min => C.fmt(min / 60, min % 60 ? 1 : 0) + ' h'
function pintarPT(ed) {
  const r = resumenPT(T)
  const metas = PT_METAS[T.turno.linea].map(([, t, m]) => `${t.toLowerCase()} ${m}/h`).join(' · ')
  const tit = T.turno.linea === 'PRENSA' ? 'prensado' : 'enlainado'
  return `
  <div class="bh-hoja-bar">
    <div class="hint" style="margin:0">Cada persona anota lo que hizo. Meta: <b>${metas}</b>. ${T.turno.estado === 'abierto' ? `Lleva <b>${horasTxt(r.minTurno)}</b> de turno.` : `Turno de <b>${horasTxt(r.minTurno)}</b>.`}</div>
    ${ed ? '<button class="btn go" data-a="ptPersona">+ Persona</button>' : ''}
  </div>
  <div class="grid kpis" style="margin-bottom:12px">
    <div class="kpi"><div class="label">Total ${tit}</div><div class="value">${C.fmt0(r.personas.reduce((s, p) => s + p.cantidad, 0))}</div>
      <div class="sub">${r.porTipo.map(p => `${p.t}: ${C.fmt0(p.cantidad)}`).join(' · ') || 'Sin producción'}</div></div>
    <div class="kpi"><div class="label">Personas</div><div class="value">${r.personas.length}</div></div>
    <div class="kpi"><div class="label">Eficiencia del grupo</div><div class="value ${efClase(r.ef)}">${pct(r.ef)}</div></div>
  </div>
  ${r.personas.map(p => {
    const c = p.causa && causa(p.causa)
    return `<div class="section bh-bloque">
    <div class="bh-bloque-head">
      <div><h2 style="margin:0"><span class="bh-nombre" data-a="verMarcador" data-c="${C.esc(p.cedula)}" title="Abrir Mi Marcador">${C.esc(opNombre(p.cedula))}</span></h2>
        <div class="hint" style="margin:0">En el proceso <b>${horasTxt(p.proceso)}</b>${+p.min_fuera ? ` · fuera <b>${p.min_fuera} min</b>${c ? ' (' + C.esc(c.corta || c.descripcion) + ')' : ''}` : ''}
          · Hizo <b>${C.fmt0(p.cantidad)}</b> · Eficiencia <b class="${efClase(p.ef)}">${pct(p.ef)}</b></div></div>
      ${ed ? `<div class="controls" style="margin:0"><button class="btn sm go" data-a="ptProd" data-c="${C.esc(p.cedula)}">+ Producción</button>
        <button class="btn sm ghost" data-a="ptFuera" data-c="${C.esc(p.cedula)}">Tiempo fuera</button>
        <button class="btn sm ghost danger" data-a="ptQuitar" data-c="${C.esc(p.cedula)}">Quitar</button></div>` : ''}
    </div>
    ${p.prod.length ? `<div class="tablebox"><table><thead><tr><th>Referencia</th><th>Cliente</th><th>Presentación</th><th class="num">Cantidad</th><th class="num">Meta/h</th>${ed ? '<th></th>' : ''}</tr></thead><tbody>
      ${p.prod.map(x => `<tr><td class="mono">${C.esc(x.codigo || '—')}</td><td class="muted">${C.esc(x.codigo ? C.m1.codeInfo(x.codigo).cliente || '' : '')}</td>
        <td>${C.esc((PT_METAS[T.turno.linea].find(m => m[0] === x.presentacion) || [, x.presentacion])[1])}</td><td class="num">${ed ? `<button class="btn sm ghost" title="Corregir la cantidad" data-a="ptEditar" data-id="${x.id}"><b>${C.fmt0(x.cantidad)}</b> ✎</button>` : `<b>${C.fmt0(x.cantidad)}</b>`}</td><td class="num muted">${C.fmt0(x.meta_hora)}</td>
        ${ed ? `<td><button class="bh-x" title="Borrar" data-a="ptBorrar" data-id="${x.id}">×</button></td>` : ''}</tr>`).join('')}
    </tbody></table></div>` : `<div class="muted" style="font-size:13px">${ed ? 'Toca "+ Producción" para anotar lo que hizo.' : 'Sin producción anotada.'}</div>`}
  </div>` }).join('') || `<div class="empty">${ed ? 'Agrega a las personas que trabajan en este turno.' : 'Sin personas.'}</div>`}`
}
function modalPersonasPT() {
  const ya = new Set((T.ptp || []).map(p => p.cedula))
  const elegidos = new Set()
  const linea = T.turno.linea
  let prio = { puntaje: o => (o.linea === linea ? 2 : 0), etiquetas: () => '' }
  C.openModal(`<h3>Personas en ${C.esc(lineaTxt(linea))}</h3>
    <input class="search" style="width:100%" type="search" id="pp-q" placeholder="Buscar por nombre o cédula…" autocomplete="off">
    <div class="hlist" id="pp-res"></div>
    <div class="modal-actions"><button class="btn ghost" data-act="closeModal">Cancelar</button> <button class="btn go" id="pp-ok">Agregar (0)</button></div>`, true)
  const draw = q => {
    const n = q.trim().toLowerCase()
    const lista = CAT.operarios.filter(o => o.activo && !ya.has(o.cedula) && (!n || (o.nombre + ' ' + o.cedula).toLowerCase().includes(n)))
      .sort((x, y) => (prio.puntaje(y) - prio.puntaje(x)) || x.nombre.localeCompare(y.nombre)).slice(0, 150)
    document.getElementById('pp-res').innerHTML = `<table><tbody>${lista.map(o => `<tr class="bh-pick ${elegidos.has(o.cedula) ? 'on' : ''}" data-ced="${C.esc(o.cedula)}">
      <td style="width:30px"><input type="checkbox" ${elegidos.has(o.cedula) ? 'checked' : ''} tabindex="-1"></td>
      <td>${C.esc(nombreCorto(o.nombre))}<div class="muted" style="font-size:11.5px">${C.esc(o.nombre)}</div><div style="margin-top:2px">${prio.etiquetas(o)}</div></td>
      <td class="muted" style="font-size:12px">${C.esc(lineaTxt(o.linea))}</td></tr>`).join('') || '<tr><td class="empty">Sin resultados</td></tr>'}</tbody></table>`
  }
  draw('')
  prioridadPersonas().then(p => { prio = p; const q2 = document.getElementById('pp-q'); if (q2) draw(q2.value) })
  const q = document.getElementById('pp-q'); setTimeout(() => q.focus(), 50)
  q.addEventListener('input', e => draw(e.target.value))
  document.getElementById('pp-res').addEventListener('click', e => {
    const tr = e.target.closest('[data-ced]'); if (!tr) return
    const c = tr.dataset.ced; elegidos.has(c) ? elegidos.delete(c) : elegidos.add(c)
    tr.classList.toggle('on', elegidos.has(c)); tr.querySelector('input').checked = elegidos.has(c)
    document.getElementById('pp-ok').textContent = `Agregar (${elegidos.size})`
  })
  document.getElementById('pp-ok').addEventListener('click', () => {
    let orden = (T.ptp || []).length
    elegidos.forEach(ced => cambio('bh_pt_personas', 'upsert', { id: uid(), turno_id: T.turno.id, cedula: ced, min_fuera: 0, causa: null, nota: '', orden: orden++ }))
    C.closeModal(); pintarTurno()
  })
}
// Producción de una persona: referencia (las trabajadas en la planta los últimos
// 2 días salen primero), presentación (prensa: pallet o bulto) y cantidad.
// Con "fila" se corrige una producción ya anotada.
async function modalProduccionPT(ced, fila) {
  const linea = T.turno.linea, metas = PT_METAS[linea]
  let codigo = fila ? fila.codigo : null, pres = fila && metas.some(m => m[0] === fila.presentacion) ? fila.presentacion : metas[0][0]
  C.openModal(`<h3>${fila ? 'Corregir producción' : 'Producción'} · ${C.esc(opNombre(ced))}</h3>
    <div class="field"><label>Referencia</label>
      <input class="search" style="width:100%" type="search" id="pr-q" placeholder="Buscar código o cliente…" autocomplete="off">
      <div class="hlist" id="pr-res" style="max-height:240px"><div class="muted" style="padding:10px">Cargando las referencias de los últimos 2 días…</div></div>
      <div class="hint" id="pr-sel" style="margin-top:6px">${codigo ? `Referencia: <b class="mono">${C.esc(codigo)}</b> ${C.esc(C.m1.codeInfo(codigo).cliente || '')}` : 'Sin referencia elegida (se puede guardar solo la cantidad).'}</div></div>
    ${metas.length > 1 ? `<div class="field"><label>Presentación</label><div class="bh-chips" id="pr-pres">${metas.map(([v, t, m]) => `<button type="button" class="bh-chip ${v === pres ? 'on' : ''}" data-p="${v}">${t} · ${m}/h</button>`).join('')}</div></div>` : ''}
    <div class="field"><label>Cantidad</label><input type="number" id="pr-cant" inputmode="numeric" min="0" step="1" class="bh-num" placeholder="0" value="${fila ? C.esc(fila.cantidad) : ''}"></div>
    <div class="modal-actions"><button class="btn ghost" data-act="closeModal">Cancelar</button><button class="btn go" id="pr-ok">Guardar</button></div>`, true)
  // Referencias trabajadas en la planta en los últimos 2 días (cualquier línea).
  let recientes = []
  try {
    const d = new Date(T.turno.fecha + 'T12:00:00'); d.setDate(d.getDate() - 2)
    const desde = d.toISOString().slice(0, 10)
    const { data: ts } = await C.supabase.from('bh_turnos').select('id').gte('fecha', desde).lte('fecha', T.turno.fecha)
    const ids = (ts || []).map(t => t.id)
    if (ids.length) {
      const [h, p] = await Promise.all([C.supabase.from('bh_hojas').select('codigo').in('turno_id', ids), C.supabase.from('bh_pt').select('codigo').in('turno_id', ids)])
      recientes = [...new Set([...(h.data || []), ...(p.data || [])].map(x => x.codigo).filter(Boolean))]
    }
  } catch (e) { recientes = [] }
  const res = document.getElementById('pr-res'); if (!res) return
  const draw = q => {
    const n = q.trim().toLowerCase()
    const todos = C.m1.codigos()
    const match = c => !n || (c.codigo + ' ' + (c.cliente || '') + ' ' + (c.descripcion || '')).toLowerCase().includes(n)
    const rec = recientes.map(k => todos.find(c => c.codigo === k) || { codigo: k, cliente: '' }).filter(match)
    const otros = n ? todos.filter(c => !recientes.includes(c.codigo) && match(c)).slice(0, 60) : []
    const fila = c => `<tr class="bh-pick ${c.codigo === codigo ? 'on' : ''}" data-ref="${C.esc(c.codigo)}"><td class="codecell">${C.esc(c.codigo)}</td><td class="muted" style="font-size:12px">${C.esc(c.cliente || '')}</td></tr>`
    res.innerHTML = `<table><tbody>
      ${rec.length ? `<tr><td colspan="2" class="muted" style="font-size:11.5px;padding-top:8px">Trabajadas en los últimos 2 días</td></tr>${rec.map(fila).join('')}` : ''}
      ${otros.length ? `<tr><td colspan="2" class="muted" style="font-size:11.5px;padding-top:8px">Otras referencias</td></tr>${otros.map(fila).join('')}` : ''}
      ${!rec.length && !otros.length ? `<tr><td class="empty">${n ? 'Sin resultados' : 'No hay referencias de los últimos 2 días: búscala.'}</td></tr>` : ''}</tbody></table>`
  }
  draw('')
  document.getElementById('pr-q').addEventListener('input', e => draw(e.target.value))
  res.addEventListener('click', e => {
    const x = e.target.closest('[data-ref]'); if (!x) return
    codigo = codigo === x.dataset.ref ? null : x.dataset.ref
    const info = codigo ? C.m1.codeInfo(codigo) : null
    document.getElementById('pr-sel').innerHTML = codigo ? `Referencia: <b class="mono">${C.esc(codigo)}</b> ${C.esc(info && info.cliente || '')}` : 'Sin referencia elegida (se puede guardar solo la cantidad).'
    draw(document.getElementById('pr-q').value)
    document.getElementById('pr-cant').focus()
  })
  const pp = document.getElementById('pr-pres')
  if (pp) pp.addEventListener('click', e => { const x = e.target.closest('[data-p]'); if (!x) return; pres = x.dataset.p; pp.querySelectorAll('[data-p]').forEach(b => b.classList.toggle('on', b.dataset.p === pres)) })
  document.getElementById('pr-ok').addEventListener('click', () => {
    const cantidad = +document.getElementById('pr-cant').value
    if (!cantidad || cantidad <= 0) { C.toast('Escribe la cantidad.'); document.getElementById('pr-cant').focus(); return }
    const meta = metas.find(m => m[0] === pres)[2]
    cambio('bh_pt', 'upsert', fila ? { ...fila, codigo, presentacion: pres, cantidad, meta_hora: meta }
      : { id: uid(), turno_id: T.turno.id, cedula: ced, codigo, presentacion: pres, cantidad, meta_hora: meta, created_at: new Date().toISOString() })
    C.closeModal(); pintarTurno()
  })
}
// Tiempo fuera del proceso: manualidad (no había material) o tiempo muerto.
// No cuenta en contra: se descuenta del tiempo con el que se mide a la persona.
function modalFueraPT(ced) {
  const p = (T.ptp || []).find(x => x.cedula === ced); if (!p) return
  let min = +p.min_fuera || 0, cau = p.causa || 'MAN'
  const rapidas = CAT.causas.filter(c => c.rapida && c.tipo !== 'tardanza')
  C.openModal(`<h3>Tiempo fuera · ${C.esc(opNombre(ced))}</h3>
    <div class="hint" style="color:var(--muted);font-size:12.5px;margin-bottom:10px">El tiempo que no estuvo en ${T.turno.linea === 'PRENSA' ? 'prensa' : 'liner'} (por ejemplo, no había sacos y se fue a manualidad). No le cuenta en contra.</div>
    <div class="field"><label>Minutos</label><div class="bh-chips" id="fu-min">${[0, 30, 60, 120, 180, 240].map(m => `<button type="button" class="bh-chip ${m === min ? 'on' : ''}" data-m="${m}">${m === 0 ? 'Nada' : m < 60 ? m + ' min' : m / 60 + ' h'}</button>`).join('')}
      <input type="number" id="fu-x" min="0" max="720" step="5" placeholder="otro" style="width:80px" value="${[0, 30, 60, 120, 180, 240].includes(min) ? '' : min}"></div></div>
    <div class="field"><label>Motivo</label><div class="bh-chips" id="fu-cau">${rapidas.map(c => `<button type="button" class="bh-chip ${c.tipo} ${c.codigo === cau ? 'on' : ''}" data-c="${C.esc(c.codigo)}">${C.esc(c.corta || c.descripcion)}</button>`).join('')}</div></div>
    <div class="field"><label>Nota (opcional)</label><input type="text" id="fu-nota" value="${C.esc(p.nota || '')}" placeholder="Ej: apoyo en corte"></div>
    <div class="modal-actions"><button class="btn ghost" data-act="closeModal">Cancelar</button><button class="btn go" id="fu-ok">Guardar</button></div>`)
  const marcar = () => {
    document.querySelectorAll('#fu-min [data-m]').forEach(b => b.classList.toggle('on', +b.dataset.m === min))
    document.querySelectorAll('#fu-cau [data-c]').forEach(b => b.classList.toggle('on', b.dataset.c === cau))
  }
  document.getElementById('fu-min').addEventListener('click', e => { const x = e.target.closest('[data-m]'); if (!x) return; min = +x.dataset.m; document.getElementById('fu-x').value = ''; marcar() })
  document.getElementById('fu-x').addEventListener('input', e => { min = Math.max(0, Math.min(720, +e.target.value || 0)); marcar() })
  document.getElementById('fu-cau').addEventListener('click', e => { const x = e.target.closest('[data-c]'); if (!x) return; cau = x.dataset.c; marcar() })
  document.getElementById('fu-ok').addEventListener('click', () => {
    cambio('bh_pt_personas', 'upsert', { ...p, min_fuera: min, causa: min ? cau : null, nota: document.getElementById('fu-nota').value.trim() })
    C.closeModal(); pintarTurno()
  })
}

/* ---------- mapa: una sola tabla por operación (vista general y hoja contraída) ---------- */
// Promedio de las horas con producción y proyección al cierre del turno.
function proyectar(porHora, horas) {
  const conDato = porHora.map((v, i) => v ? i : -1).filter(i => i >= 0)
  const total = porHora.reduce((s, v) => s + v, 0)
  if (!conDato.length) return { prom: 0, proyeccion: null }
  const prom = total / conDato.length
  const ultima = conDato[conDato.length - 1]
  return { prom, proyeccion: Math.round(total + prom * horas.filter(h => h.i > ultima).length) }
}
// Fondo de la casilla con el color de la referencia; si en esa hora hubo dos, se parte en franjas.
function fondoCelda(ids, colorHoja) {
  const cs = [...ids].map(id => colorHoja.get(id) + '4d')
  if (!cs.length) return ''
  if (cs.length === 1) return `background:${cs[0]}`
  const paso = 100 / cs.length
  return `background:linear-gradient(90deg,${cs.map((c, i) => `${c} ${i * paso}% ${(i + 1) * paso}%`).join(',')})`
}
// filas: [{ operacion, meta, porHora, acum, hojasHora, total, personas, ef, turnoMeta, cuello, bloqueId }]
function tablaMapa(filas, horas, colorHoja, conMeta) {
  return `
  <div class="section bh-bloque bh-mapa" style="padding:10px">
    <div class="tablebox bh-grid"><table>
      <thead><tr><th class="bh-op">Operación</th>${conMeta ? '<th class="num">Meta/h</th>' : ''}${horas.map(h => `<th class="num">${h.label}</th>`).join('')}<th class="num">Total</th><th class="num">Pers.</th><th class="num">Efic.</th>${verProyeccion ? '<th class="num">Proyección</th>' : ''}</tr></thead>
      <tbody>${filas.map(o => { const p = proyectar(o.porHora, horas); return `<tr class="${o.cuello ? 'bh-fila-cuello' : ''}">
        <td class="bh-op">${o.bloqueId ? `<span class="bh-nombre" data-a="verBloque" data-id="${o.bloqueId}" title="Ver el detalle de esta operación">${C.esc(o.operacion)}</span>` : `<span>${C.esc(o.operacion)}</span>`}</td>
        ${conMeta ? `<td class="num muted">${C.esc(o.meta)}</td>` : ''}
        ${horas.map(h => `<td class="num bh-gcel" style="${fondoCelda(o.hojasHora[h.i], colorHoja)}">${o.porHora[h.i] ? `<span class="bh-u">${C.fmt0(o.porHora[h.i])}</span><span class="bh-ac">${C.fmt0(o.acum[h.i])}</span>` : ''}</td>`).join('')}
        <td class="num"><b>${C.fmt0(o.total)}</b></td><td class="num">${o.personas}</td>
        <td class="num ${efClase(o.ef)}">${o.turnoMeta && o.ef == null ? '<small>al cierre</small>' : pct(o.ef)}</td>
        ${verProyeccion ? `<td class="num bh-proy">${p.proyeccion != null ? `≈ <b>${C.fmt0(p.proyeccion)}</b><small>${C.fmt(p.prom, 1)}/h</small>` : '—'}</td>` : ''}
      </tr>` }).join('') || `<tr><td colspan="${horas.length + 5}" class="empty">Aún no hay operaciones.</td></tr>`}</tbody>
    </table></div>
    <div class="count">Cada casilla: arriba lo de la hora, abajo el acumulado.${colorHoja.size > 1 ? ' El color indica la referencia trabajada en esa hora.' : ''}${verProyeccion ? ' La proyección supone que se sigue al mismo promedio por hora (de las horas trabajadas) hasta el final del turno.' : ''}</div>
  </div>`
}
const botonProyeccion = () => `<button class="btn sm ${verProyeccion ? 'go' : 'ghost'}" data-a="proyeccion">${verProyeccion ? '✓ Proyección al cierre' : 'Ver proyección al cierre'}</button>`
const colorDeHojas = () => new Map(T.hojas.map((h, i) => [h.id, COLORES[i % COLORES.length]]))

/* ---------- vista general: todo el turno unido por operación ---------- */
function pintarGeneral() {
  const { horas, lista } = resumenOperaciones(T)
  const colorHoja = colorDeHojas()
  const conGente = lista.filter(o => o.personas.size && o.total > 0 && !o.turnoMeta)
  const cuello = conGente.length > 1 ? conGente.reduce((m, o) => o.total < m.total ? o : m) : null
  const filas = lista.map(o => ({ ...o, personas: o.personas.size, cuello: cuello && cuello.operacion === o.operacion }))
  return `
  <div class="bh-hoja-bar">
    <div class="bh-leyenda">${T.hojas.map(h => `<span><i style="background:${colorHoja.get(h.id)}"></i>${C.esc(h.codigo)} · ${C.esc(C.m1.codeInfo(h.codigo).cliente || '')}</span>`).join('')}</div>
    ${botonProyeccion()}
  </div>
  ${cuello ? `<div class="banner bh-cuello">Cuello de botella del turno: <b>${C.esc(cuello.operacion)}</b> con ${C.fmt0(cuello.total)} sacos.</div>` : ''}
  ${tablaMapa(filas, horas, colorHoja, false)}`
}

/* ---------- vista de eficiencia por persona ---------- */
// Une las operaciones de cada operario en el turno. El nombre abre su Mi Marcador.
function pintarPersonas() {
  const slots = slotsTurno(T.turno.turno, T.turno.fecha)
  const mapa = new Map()
  T.asig.forEach(a => {
    const b = T.bloques.find(x => x.id === a.bloque_id); if (!b) return
    const r = resumenAsig(a, b)
    let p = mapa.get(a.cedula)
    if (!p) { p = { cedula: a.cedula, ops: [], total: 0, esperado: 0, horasSet: new Set(), tmHora: new Map(), soloTurno: true }; mapa.set(a.cedula, p) }
    // Si en una misma hora estuvo en dos referencias u operaciones, la hora y su tiempo muerto cuentan una vez.
    slots.forEach(h => {
      const g = reg(a.id, h.i); if (!horaRegistrada(g)) return
      p.horasSet.add(h.i)
      const c = g.tm_causa && causa(g.tm_causa)
      if (c && c.tipo !== 'tardanza') p.tmHora.set(h.i, Math.max(p.tmHora.get(h.i) || 0, +g.tm_minutos || 0))
    })
    p.ops.push({ operacion: nombreBloque(b), ef: r.ef, total: r.total, turno: sinHoras(b) })
    p.total += r.total
    if (r.esperado) { p.esperado += r.esperado; p.soloTurno = false }
    else if (sinHoras(b) && r.ef != null) (p.especiales = p.especiales || []).push(r.ef)
  })
  // Quien solo va al cierre o por promedio toma esa eficiencia.
  const prom = v => v && v.length ? v.reduce((s, x) => s + x, 0) / v.length : null
  const lista = [...mapa.values()].map(p => ({ ...p, horas: p.horasSet.size, tm: [...p.tmHora.values()].reduce((s, v) => s + v, 0), ef: p.esperado ? p.total / p.esperado : (p.soloTurno ? prom(p.especiales) : null) }))
    .sort((x, y) => (y.ef ?? -1) - (x.ef ?? -1))
  const conEf = lista.filter(p => p.esperado)
  const efLinea = conEf.length ? conEf.reduce((s, p) => s + p.total, 0) / conEf.reduce((s, p) => s + p.esperado, 0) : null
  const enBono = lista.filter(p => p.ef != null && p.ef >= 0.9).length
  return `
  <div class="bh-hoja-bar"><div class="hint" style="margin:0">Toca el nombre para abrir su <b>Mi Marcador</b>. Eficiencia con lo registrado hasta ahora.</div></div>
  <div class="grid kpis" style="margin-bottom:12px">
    <div class="kpi"><div class="label">Personas</div><div class="value">${lista.length}</div></div>
    <div class="kpi"><div class="label">Eficiencia del grupo</div><div class="value ${efClase(efLinea)}">${pct(efLinea)}</div></div>
    <div class="kpi"><div class="label">En 90 % o más</div><div class="value">${enBono}<small style="font-size:14px;color:var(--muted)"> / ${lista.length}</small></div></div>
  </div>
  <div class="section" style="padding:10px"><div class="tablebox"><table class="bh-pers">
    <thead><tr><th>#</th><th>Operario</th><th>Operaciones del turno</th><th class="num">Horas</th><th class="num">Producido</th><th class="num">Esperado</th><th class="num">TM</th><th>Eficiencia</th></tr></thead>
    <tbody>${lista.map((p, k) => `<tr>
      <td class="muted">${k + 1}</td>
      <td><span class="bh-nombre" data-a="verMarcador" data-c="${C.esc(p.cedula)}" title="Abrir Mi Marcador">${C.esc(opNombre(p.cedula))}</span></td>
      <td>${p.ops.map(o => `<span class="bh-pop">${C.esc(o.operacion)} <b class="${efClase(o.ef)}">${o.turno && o.ef == null ? 'al cierre' : pct(o.ef)}</b></span>`).join('')}</td>
      <td class="num">${p.horas}</td>
      <td class="num"><b>${C.fmt0(p.total)}</b></td>
      <td class="num muted">${p.esperado ? C.fmt0(p.esperado) : '—'}</td>
      <td class="num muted">${p.tm ? p.tm + '′' : ''}</td>
      <td><div class="bh-efbar"><i class="${efClase(p.ef)}" style="width:${Math.min(100, Math.round((p.ef || 0) * 100))}%"></i><b class="${efClase(p.ef)}">${p.ef == null && p.soloTurno ? 'al cierre' : pct(p.ef)}</b></div></td>
    </tr>`).join('')}</tbody>
  </table></div>
  <div class="count">Producido frente a lo esperado según la meta de cada operación (con el ajuste de polivalencia) y el tiempo disponible. TM: minutos de tiempo muerto que descuentan.</div></div>`
}

function pintarHoja(hoja, ed) {
  const horas = horasTurno(T.turno.turno, T.turno.fecha)
  const todos = T.bloques.filter(b => b.hoja_id === hoja.id && !esMesa(b)).sort((a, b) => a.orden - b.orden)
  const bloques = todos.filter(b => b.area !== MANGUITA)
  const res = new Map(todos.map(b => [b.id, resumenBloque(b)]))
  const conGente = bloques.filter(b => res.get(b.id).asig.length && res.get(b.id).total > 0)
  const cuello = conGente.length > 1 ? conGente.reduce((m, b) => res.get(b.id).total < res.get(m.id).total ? b : m) : null
  const c = C.m1.codeInfo(hoja.codigo)
  const mapa = bloques.length && hojasMapa.has(hoja.id)
  const colorHoja = new Map([[hoja.id, colorDeHojas().get(hoja.id)]])
  const filasMapa = () => bloques.map(b => {
    const r = res.get(b.id)
    return {
      operacion: b.operacion, bloqueId: b.id, porHora: r.porHora, acum: r.acum, total: r.total, personas: r.asig.length, ef: r.ef,
      turnoMeta: sinHoras(b), cuello: cuello && cuello.id === b.id,
      hojasHora: r.porHora.map(v => v ? new Set([hoja.id]) : new Set()),
      meta: b.meta_origen === 'turno' ? 'turno' : b.meta_origen === 'promedio' ? 'promedio' : b.meta_hora != null ? metaTxt(b.meta_hora) : '—',
    }
  })
  return `
  <div class="bh-hoja-bar">
    <div class="bh-banda" style="--hc:${colorHoja.get(hoja.id)};margin:0"><b class="mono">${C.esc(hoja.codigo)}</b>${hoja.pedido ? `<span>· Pedido <b>${C.esc(hoja.pedido)}</b></span>` : ''}
      <span>· ${C.esc([c.descripcion, c.linea ? 'Línea ' + c.linea : ''].filter(Boolean).join(' · '))}</span></div>
    <div class="controls" style="margin:0">
      ${ed ? `<button class="btn sm ghost" data-a="editarHoja" data-id="${hoja.id}">✎ Cambiar pedido</button>` : ''}
      ${mapa ? botonProyeccion() : ''}
      ${bloques.length ? `<button class="btn sm ${mapa ? 'go' : 'ghost'}" data-a="toggleMapa">${mapa ? '☰ Ver detalle' : '▦ Ver mapa'}</button>` : ''}
    </div>
  </div>
  ${cuello ? `<div class="banner bh-cuello">Cuello de botella: <b>${C.esc(cuello.operacion)}</b> con ${C.fmt0(res.get(cuello.id).total)} sacos acumulados.</div>` : ''}
  ${mapa ? tablaMapa(filasMapa(), horas, colorHoja, true) : bloques.map(b => pintarBloque(b, res.get(b.id), horas, ed, cuello && cuello.id === b.id, bloques)).join('')}
  ${ed ? `<div class="controls" style="margin-top:14px"><button class="btn go" data-a="operacion">+ Operación</button></div>` : ''}
  ${pintarRevision(ed)}
  ${pintarManguita(hoja, todos.filter(b => b.area === MANGUITA), res, horas, ed)}
  ${ed ? `<div class="controls" style="margin-top:14px"><button class="btn ghost danger" data-a="quitarHoja">Quitar esta referencia</button></div>` : ''}`
}

/* ---------- Revisión del turno (mesas) ---------- */
// Se ve igual en todas las hojas: revisa los sacos de todas las referencias del turno.
function pintarRevision(ed) {
  const mesas = mesasDe()
  if (!mesas.length) return ''
  const horas = horasTurno(T.turno.turno, T.turno.fecha)
  const suma = mesas.reduce((s, b) => s + (+b.meta_mesa || 0), 0)
  return `
  <div class="section bh-revision">
    <div class="bh-bloque-head">
      <div><h2 style="margin:0">Revisión del turno</h2>
        <div class="hint" style="margin:0">Revisan los sacos de <b>todas las referencias</b> del turno. Meta del turno <b>${C.fmt0(T.turno.meta_turno || 0)}</b> repartida en ${mesas.length} ${mesas.length === 1 ? 'mesa' : 'mesas'}: ${mesas.map(b => `Mesa ${b.mesa} <b>${C.fmt0(b.meta_mesa)}</b>`).join(' · ')}${T.turno.meta_turno && suma !== +T.turno.meta_turno ? ' · <b class="bajo">no suma la meta del turno</b>' : ''}</div></div>
      ${ed ? '<div class="controls" style="margin:0"><button class="btn sm ghost" data-a="mesas">✎ Mesas y metas</button></div>' : ''}
    </div>
    ${mesas.map(b => pintarBloque(b, resumenBloque(b), horas, ed, false)).join('')}
  </div>`
}
// Elegir cuántas mesas (1 a 3) y repartir entre ellas la meta del turno.
function modalMesas() {
  const total = +T.turno.meta_turno || 0
  if (!total) { C.toast('Primero escribe la meta del turno (arriba, en ✎).'); return }
  const antes = mesasDe()
  let n = antes.length || 1
  const igual = k => { const base = Math.floor(total / k); return Array.from({ length: k }, (_, j) => base + (j === 0 ? total - base * k : 0)) }
  let metas = antes.length ? antes.map(b => +b.meta_mesa || 0) : igual(1)
  C.openModal(`<h3>Mesas de revisión</h3>
    <div class="hint" style="color:var(--muted);font-size:12.5px;margin-bottom:10px">La revisión es de todo el turno (todas las referencias). Cada mesa es una pareja. Reparte entre las mesas la meta del turno: <b>${C.fmt0(total)}</b> sacos.</div>
    <div class="field"><label>¿Cuántas mesas?</label><div class="bh-chips bh-mesas-n" id="ms-n">${[1, 2, 3].map(k => `<button type="button" class="bh-chip" data-n="${k}">${k}</button>`).join('')}</div></div>
    <div id="ms-metas"></div>
    <div class="hint" id="ms-suma" style="font-size:13px;margin:6px 0"></div>
    <button type="button" class="btn sm ghost" id="ms-igual">Repartir por igual</button>
    <div class="modal-actions"><button class="btn ghost" data-act="closeModal">Cancelar</button><button class="btn go" id="ms-ok">Guardar</button></div>`)
  const caja = document.getElementById('ms-metas')
  const sumar = () => {
    const s = metas.reduce((a, v) => a + (+v || 0), 0)
    document.getElementById('ms-suma').innerHTML = s === total ? `Repartido: <b class="ok">${C.fmt0(s)} de ${C.fmt0(total)}</b> ✓`
      : `Repartido: <b class="bajo">${C.fmt0(s)} de ${C.fmt0(total)}</b> · ${s < total ? 'faltan ' + C.fmt0(total - s) : 'sobran ' + C.fmt0(s - total)}`
  }
  const pintar = () => {
    document.querySelectorAll('#ms-n [data-n]').forEach(x => x.classList.toggle('on', +x.dataset.n === n))
    caja.innerHTML = metas.map((v, j) => `<div class="field bh-mesa-meta"><label>Mesa ${j + 1} · sacos del turno</label>
      <input type="number" min="1" step="1" inputmode="numeric" data-j="${j}" value="${v || ''}"><span class="muted">≈ ${metaTxt(metaHoraMesa(+v || 0))}/h</span></div>`).join('')
    sumar()
  }
  document.getElementById('ms-n').addEventListener('click', e => { const x = e.target.closest('[data-n]'); if (!x) return; n = +x.dataset.n; metas = igual(n); pintar() })
  document.getElementById('ms-igual').addEventListener('click', () => { metas = igual(n); pintar() })
  caja.addEventListener('input', e => {
    const j = e.target.dataset.j; if (j == null) return
    metas[+j] = +e.target.value || 0
    e.target.nextElementSibling.textContent = `≈ ${metaTxt(metaHoraMesa(metas[+j]))}/h`
    sumar()
  })
  pintar()
  document.getElementById('ms-ok').addEventListener('click', () => {
    if (metas.some(v => !(v > 0))) { C.toast('Cada mesa necesita su meta.'); return }
    const s = metas.reduce((a, v) => a + v, 0)
    if (s !== total) { C.toast(`Las mesas deben sumar la meta del turno (${C.fmt0(total)}). Van ${C.fmt0(s)}.`); return }
    const hojaId = antes.length ? antes[0].hoja_id : hojaActual
    const sobran = antes.filter(b => b.mesa > n)
    const guardar = () => {
      metas.forEach((v, j) => {
        const b = antes.find(x => x.mesa === j + 1)
        const fila = { ...(b || { id: uid(), turno_id: T.turno.id, hoja_id: hojaId, operacion: 'Revisión', area: null, ref: null, orden: 900 + j }),
          pareja: true, mesa: j + 1, meta_mesa: v, meta_hora: metaHoraMesa(v), meta_origen: 'mesa' }
        cambio('bh_bloques', 'upsert', fila)
      })
      sobran.forEach(b => cambio('bh_bloques', 'delete', { id: b.id }))
      C.closeModal(); pintarTurno()
      // Si una mesa nueva no tiene gente, se pide de una vez.
      const vacia = mesasDe().find(b => !T.asig.some(a => a.bloque_id === b.id))
      if (vacia) modalPersonas(vacia.id)
    }
    const conGente = sobran.filter(b => T.asig.some(a => a.bloque_id === b.id))
    if (conGente.length) confirmar('Quitar mesas', `Pasas a ${n} ${n === 1 ? 'mesa' : 'mesas'}: se quita ${conGente.map(b => 'la Mesa ' + b.mesa).join(' y ')} con sus personas y horas registradas. ¿Seguir?`, guardar)
    else guardar()
  })
}
// Si cambia la meta del turno (o el turno), las mesas conservan su proporción.
function reescalarMesas() {
  const mesas = mesasDe(), total = +T.turno.meta_turno || 0
  const suma = mesas.reduce((s, b) => s + (+b.meta_mesa || 0), 0)
  if (!mesas.length || !total || !suma) return
  const nuevas = mesas.map(b => Math.max(1, Math.round(b.meta_mesa * total / suma)))
  nuevas[0] += total - nuevas.reduce((s, v) => s + v, 0)
  mesas.forEach((b, j) => cambio('bh_bloques', 'upsert', { ...b, meta_mesa: nuevas[j], meta_hora: metaHoraMesa(nuevas[j]) }))
}

/* ---------- línea Manguita ---------- */
// La hoja interna del turno de Manguita (sin código de cliente). Se crea al agregar a la primera persona.
function hojaManguita(crear) {
  let h = T.hojas[0]
  if (!h && crear) { h = { id: uid(), turno_id: T.turno.id, codigo: null, pedido: null, orden: 0 }; cambio('bh_hojas', 'upsert', h) }
  if (h) hojaActual = h.id
  return h
}
function pintarTurnoManguita(ed) {
  const horas = horasTurno(T.turno.turno, T.turno.fecha)
  const hoja = hojaManguita(false)
  const bloques = hoja ? T.bloques.filter(b => b.hoja_id === hoja.id).sort((a, b) => a.orden - b.orden) : []
  const res = new Map(bloques.map(b => [b.id, resumenBloque(b)]))
  const vistaPers = vistaTurno === 'personas' && T.asig.length
  return `
  ${T.asig.length ? `<div class="bh-hojas">
    <button class="bh-hoja vista ${!vistaPers ? 'on' : ''}" data-a="vistaManguita"><b>Manguita</b><span>Personas y sus operaciones</span></button>
    <button class="bh-hoja vista ${vistaPers ? 'on' : ''}" data-a="vistaPersonas"><b>% Eficiencia por persona</b><span>Cómo va cada operaria</span></button>
  </div>` : ''}
  ${vistaPers ? pintarPersonas() : pintarManguita(hoja, bloques, res, horas, ed, true)}`
}

/* ---------- Manguita: por persona y luego sus operaciones ---------- */
// En la línea Manguita es la pantalla del turno. Dentro de las hojas de las demás líneas solo se
// ve lo que se anotó antes del cambio (9 y 10 de noviembre de 2026); ahí ya no se agrega más.
// Cada operación de cada persona es un bloque (área manguita) con su meta y una sola persona.
// Las líderes (máximo 2) van con la eficiencia de las operarias de manguita del turno.
function pintarManguita(hoja, bloques, res, horas, ed, agregar = false) {
  const lider = bloques.find(b => b.operacion === LIDER)
  const ops = bloques.filter(b => b.operacion !== LIDER)
  const personas = new Map()
  ops.forEach(b => res.get(b.id).asig.forEach(a => { const p = personas.get(a.cedula) || []; p.push([b, a]); personas.set(a.cedula, p) }))
  const efM = efPromedio(T, MANGUITA)
  const lideres = lider ? res.get(lider.id).asig : []
  if (!ops.length && !lideres.length && !agregar) return ''
  const add = ed && agregar
  return `
  <div class="section bh-manguita">
    <div class="bh-bloque-head">
      <div><h2 style="margin:0">Manguita</h2>
        <div class="hint" style="margin:0">Válvulas, bolsillos, carteritas, solapas, ziplocks y demás accesorios. Primero la persona, luego sus operaciones. Eficiencia de manguita en el turno: <b class="${efClase(efM)}">${pct(efM)}</b>
        ${agregar ? '' : '<br>Anotado aquí antes de que Manguita pasara a ser una línea aparte. Lo nuevo va en un turno de la línea <b>Manguita</b>.'}</div></div>
      ${add ? `<div class="controls" style="margin:0"><button class="btn sm go" data-a="mgPersona">+ Persona</button>
        ${lideres.length < 2 ? '<button class="btn sm ghost" data-a="mgLider">+ Líder</button>' : ''}</div>` : ''}
    </div>
    ${lideres.length ? `<div class="bh-lideres">Líderes: ${lideres.map(a => `<span class="bh-pop">${C.esc(opNombre(a.cedula))}${ed ? ` <button class="bh-x" title="Quitar" data-a="quitarAsig" data-id="${a.id}">×</button>` : ''}</span>`).join('')}
      <span class="muted">· van con el promedio de manguita (<b class="${efClase(efM)}">${pct(efM)}</b>)</span></div>` : ''}
    ${[...personas.entries()].map(([ced, lista]) => {
      let tot = 0, esp = 0
      lista.forEach(([b, a]) => { const r = resumenAsig(a, b); tot += r.total; esp += r.esperado || 0 })
      const ef = esp ? tot / esp : null
      return `<div class="bh-mg-persona">
        <div class="bh-mg-head"><b><span class="bh-nombre" data-a="verMarcador" data-c="${C.esc(ced)}" title="Abrir Mi Marcador">${C.esc(opNombre(ced))}</span></b>
          <span>Eficiencia <b class="${efClase(ef)}">${pct(ef)}</b></span>
          ${ed ? `<span class="bh-mg-acc">${add ? `<button class="btn sm ghost" data-a="mgOperacion" data-c="${C.esc(ced)}">+ Operación</button>` : ''}
            <button class="btn sm ghost danger" data-a="mgQuitarPersona" data-c="${C.esc(ced)}">Quitar persona</button></span>` : ''}</div>
        <div class="tablebox bh-grid"><table>
          <thead><tr><th class="bh-op">Operación</th><th class="num">Meta/h</th>${horas.map(h => `<th class="num">${h.label}</th>`).join('')}<th class="num">Total</th><th class="num">Efic.</th></tr></thead>
          <tbody>${lista.map(([b, a]) => { const ra = resumenAsig(a, b); return `<tr>
            <td class="bh-op bh-mg-op">${ed ? `<button class="bh-quitar" title="Quitar esta operación" data-a="quitarBloque" data-id="${b.id}">✕</button>` : ''}<span ${ed ? `class="bh-nombre" data-a="mgEditar" data-id="${b.id}" title="Cambiar operación o meta"` : ''}>${C.esc(b.operacion)}</span></td>
            <td class="num muted">${b.meta_hora != null ? metaTxt(b.meta_hora) : '—'}</td>
            ${horas.map(h => celda(a, h.i, ra.acum[h.i], ed)).join('')}
            <td class="num"><b>${C.fmt0(ra.total)}</b></td><td class="num ${efClase(ra.ef)}">${pct(ra.ef)}</td></tr>` }).join('')}</tbody>
        </table></div></div>`
    }).join('') || `<div class="muted" style="font-size:13px">${add ? 'Toca "+ Persona" para agregar a quien trabaja en manguita.' : 'Sin personas en manguita.'}</div>`}
  </div>`
}

function pintarBloque(b, r, horas, ed, esCuello, hermanos = []) {
  const meta = esMesa(b) ? `${C.fmt0(b.meta_mesa)} del turno (${metaTxt(b.meta_hora)}/h)` : sinHoras(b) ? metaEspecialTxt(b) : b.meta_hora != null ? `${C.fmt(b.meta_hora, b.meta_hora % 1 ? 1 : 0)}/h` : 'sin meta'
  const origen = { estudio: ['si', 'Métodos y Tiempos'], manual: ['inc', 'Manual'], turno: ['man', 'Meta del turno'], promedio: ['man', 'Promedio del grupo'], mesa: ['man', 'Meta del turno repartida'] }[b.meta_origen] || ['inc', 'Manual']
  const lleno = r.asig.length >= MAX_PERSONAS(b)
  // Con el DD5 van las personas de pie de máquina.
  const botonPie = ed && b.operacion === 'DD5' && !hermanos.some(x => x.operacion === PIE) ? `<button class="btn sm ghost" data-a="pieMaquina">+ Pie de máquina</button>` : ''
  // Al cierre o por promedio: solo los nombres y la eficiencia del grupo (no se anota hora a hora).
  if (sinHoras(b)) return `
  <div class="section bh-bloque bh-especial">
    <div class="bh-bloque-head">
      <div><h2 style="margin:0">${C.esc(b.operacion)} <span class="muted" style="font-size:12px;font-weight:500">${r.asig.length} pers.</span></h2>
        <div class="hint" style="margin:0">Meta <b>${C.esc(meta)}</b> · ${b.meta_origen === 'turno' ? 'Calificación' : 'Eficiencia'} <b class="${efClase(r.ef)}">${r.ef == null ? (b.meta_origen === 'turno' ? 'al cierre' : '—') : pct(r.ef)}</b>
          · ${b.meta_origen === 'turno' ? 'Se califica con lo fabricado al terminar ÷ meta del turno.' : `Va con la eficiencia ${b.ref === MANGUITA ? 'de manguita' : 'promedio del ' + C.esc(b.ref)} en el turno.`}</div></div>
      ${ed ? `<div class="controls" style="margin:0">${lleno ? '' : `<button class="btn sm go" data-a="personas" data-id="${b.id}">+ Persona</button>`}
        <button class="btn sm ghost danger" data-a="quitarBloque" data-id="${b.id}">Quitar</button></div>` : ''}
    </div>
    <div class="bh-lideres">${r.asig.map(a => `<span class="bh-pop"><span class="bh-nombre" data-a="verMarcador" data-c="${C.esc(a.cedula)}">${C.esc(opNombre(a.cedula))}</span>${ed ? ` <button class="bh-x" title="Quitar de esta operación" data-a="quitarAsig" data-id="${a.id}">×</button>` : ''}</span>`).join('') || `<span class="muted">${ed ? 'Agrega a las personas.' : 'Sin personas.'}</span>`}</div>
  </div>`
  const contraido = colapsados.has(b.id)
  const titulo = `<button class="bh-toggle" data-a="toggleBloque" data-id="${b.id}" title="${contraido ? 'Ver personas' : 'Ocultar personas'}">
        <span class="bh-chev">${contraido ? '▸' : '▾'}</span><h2>${C.esc(nombreBloque(b))}</h2><span class="muted" style="font-size:12px">${r.asig.length} pers.</span></button>`
  if (contraido) return `
  <div class="section bh-bloque contraido ${esCuello ? 'cuello' : ''}">
    <div class="bh-bloque-head">
      <div>${titulo}
        <div class="hint" style="margin:0">Meta <b>${meta}</b> · Total <b>${C.fmt0(r.total)}</b> · ${b.meta_origen === 'turno' ? 'Calificación' : 'Eficiencia'} <b class="${efClase(r.ef)}">${b.meta_origen === 'turno' && r.ef == null ? 'al cierre' : pct(r.ef)}</b></div></div>
    </div>
    <div class="tablebox bh-grid"><table>
      <thead><tr><th class="bh-op">Operación</th>${horas.map(h => `<th class="num">${h.label}</th>`).join('')}<th class="num">Total</th><th class="num">Efic.</th></tr></thead>
      <tbody>
        <tr><td class="bh-op">Por hora</td>${horas.map(h => `<td class="num">${r.porHora[h.i] ? C.fmt0(r.porHora[h.i]) : ''}</td>`).join('')}<td class="num"><b>${C.fmt0(r.total)}</b></td><td class="num ${efClase(r.ef)}">${pct(r.ef)}</td></tr>
        <tr class="bh-acum"><td class="bh-op">Acumulado</td>${horas.map(h => `<td class="num">${r.porHora[h.i] ? C.fmt0(r.acum[h.i]) : ''}</td>`).join('')}<td class="num"></td><td class="num"></td></tr>
      </tbody>
    </table></div>
  </div>`
  return `
  <div class="section bh-bloque ${esCuello ? 'cuello' : ''}">
    <div class="bh-bloque-head">
      <div>${titulo}
        <div class="hint" style="margin:0">Meta <b>${meta}</b> · <span class="pill ${origen[0]}">${origen[1]}</span>
        · Total <b>${C.fmt0(r.total)}</b> · Eficiencia <b class="${efClase(r.ef)}">${pct(r.ef)}</b>${b.pareja ? ' · <span class="pill man">En pareja</span>' : ''}</div></div>
      ${ed ? `<div class="controls" style="margin:0">${lleno ? '' : `<button class="btn sm go" data-a="personas" data-id="${b.id}">+ Persona</button>`}
        ${botonPie}
        ${esMesa(b) ? '' : `<button class="btn sm ghost" data-a="editarBloque" data-id="${b.id}">✎ Editar</button>
        <button class="btn sm ghost danger" data-a="quitarBloque" data-id="${b.id}">Quitar</button>`}</div>` : ''}
    </div>
    ${b.pareja ? '<div class="hint" style="margin:0 0 6px">Las dos personas trabajan la misma pieza: se anota una sola cantidad por hora para la pareja y las dos quedan con la misma eficiencia.</div>' : ''}
    <div class="tablebox bh-grid"><table>
      <thead><tr><th class="bh-op">Operario</th>${horas.map(h => `<th class="num">${h.label}</th>`).join('')}<th class="num">Total</th><th class="num">Efic.</th></tr></thead>
      <tbody>
        ${(b.pareja ? r.asig.slice(0, 1) : r.asig).map(a => { const ra = resumenAsig(a, b); const gente = b.pareja ? r.asig : [a]; return `<tr>
          <td class="bh-op">${gente.map(p => `<span ${ed ? `class="bh-nombre" data-a="editarAsig" data-id="${p.id}" title="Editar persona"` : ''}>${C.esc(opNombre(p.cedula))}</span>${!b.pareja && +p.factor < 1 ? `<button class="bh-factor" ${ed ? `data-a="factor" data-id="${p.id}"` : ''} title="Meta ajustada por cambio de operación (${Math.round(p.factor * 100)} %)">${b.meta_hora ? 'meta ' + metaTxt(b.meta_hora * p.factor) + '/h' : Math.round(p.factor * 100) + '%'}</button>` : ''}${ed ? `<button class="bh-x" title="Quitar de esta operación" data-a="quitarAsig" data-id="${p.id}">×</button>` : ''}`).join(b.pareja ? '<span class="muted"> y </span>' : '')}</td>
          ${horas.map(h => celda(a, h.i, ra.acum[h.i], ed)).join('')}
          <td class="num"><b>${C.fmt0(ra.total)}</b></td><td class="num ${efClase(ra.ef)}">${pct(ra.ef)}</td></tr>` }).join('')}
        ${r.asig.length ? `<tr class="bh-acum"><td class="bh-op">Acumulado operación</td>${horas.map(h => `<td class="num">${r.porHora[h.i] ? `<span class="bh-acum-total">${C.fmt0(r.acum[h.i])}</span><span class="bh-acum-hora">${C.fmt0(r.porHora[h.i])}</span>` : ''}</td>`).join('')}<td class="num"><b>${C.fmt0(r.total)}</b></td><td class="num ${efClase(r.ef)}">${pct(r.ef)}</td></tr>`
          : `<tr><td colspan="${horas.length + 3}" class="empty">${ed ? 'Agrega a las personas de esta operación.' : 'Sin personas.'}</td></tr>`}
      </tbody>
    </table></div>
  </div>`
}

function celda(a, h, acum, ed) {
  const r = reg(a.id, h)
  const c = r && r.tm_causa ? causa(r.tm_causa) : null
  const u = r && r.unidades != null ? C.fmt0(r.unidades) : ''
  const tm = c ? `<span class="bh-tm ${c.tipo}" title="${C.esc(c.descripcion)}">${C.esc(c.codigo === '411' ? 'DM' : c.codigo === '425' ? 'FM' : c.codigo)}${r.tm_minutos ? ' ' + r.tm_minutos + '′' : ''}</span>` : ''
  const contenido = (u || tm) ? `<span class="bh-u">${u}</span>${u ? `<span class="bh-ac">${C.fmt0(acum)}</span>` : ''}${tm}` : (ed ? '<span class="bh-vacio">+</span>' : '')
  return `<td class="bh-cel ${r && r.nota ? 'nota' : ''}" ${ed ? `data-a="celda" data-id="${a.id}" data-h="${h}"` : ''} title="${r && r.nota ? C.esc(r.nota) : ''}">${contenido}</td>`
}

/* ---------- casilla: unidades y tiempo muerto ---------- */
function modalCelda(asigId, h) {
  const a = T.asig.find(x => x.id === asigId); if (!a) return
  const b = T.bloques.find(x => x.id === a.bloque_id)
  const horas = slotsTurno(T.turno.turno, T.turno.fecha)
  const r = reg(asigId, h) || {}
  let tmSel = r.tm_causa || '', minSel = r.tm_minutos || 60
  const rapidas = CAT.causas.filter(c => c.rapida)
  const otras = CAT.causas.filter(c => !c.rapida)
  const iniH = (horas[h].h + 23) % 24
  const rango = `${iniH % 12 || 12} a ${horas[h].label}`
  const quien = b.pareja ? T.asig.filter(x => x.bloque_id === b.id).map(x => opNombre(x.cedula)).join(' y ') : opNombre(a.cedula)
  C.openModal(`<h3>${C.esc(quien)}</h3>
    <div class="hint" style="color:var(--muted);font-size:12.5px;margin-bottom:10px">${C.esc(b.operacion)} · hora ${C.esc(rango)}${b.meta_hora ? ` · meta ${C.fmt(b.meta_hora, b.meta_hora % 1 ? 1 : 0)}/h` : ''}</div>
    <div class="field"><label>Unidades (sacos) en esta hora</label>
      <div class="bh-entrada">
        <input type="number" id="ce-u" inputmode="numeric" enterkeyhint="next" min="0" step="1" class="bh-num" value="${r.unidades ?? ''}" placeholder="0">
        <button class="btn" id="ce-ok" title="Guardar y cerrar">✓ Guardar</button>
        <button class="btn go" id="ce-sig" title="Guardar y pasar a la siguiente persona">Siguiente ↓</button>
      </div>
      <div class="bh-alerta" id="ce-alerta" hidden></div></div>
    <div class="field"><label>Tiempo muerto o novedad (opcional)</label>
      <div class="bh-chips" id="ce-tm">${rapidas.map(c => `<button type="button" class="bh-chip ${c.tipo} ${tmSel === c.codigo ? 'on' : ''}" data-c="${C.esc(c.codigo)}">${C.esc(c.corta || c.descripcion)}</button>`).join('')}</div>
      <select id="ce-otra" style="margin-top:8px"><option value="">Otras causas…</option>${otras.map(c => `<option value="${C.esc(c.codigo)}" ${tmSel === c.codigo ? 'selected' : ''}>${C.esc(c.codigo)} · ${C.esc(c.descripcion)}</option>`).join('')}</select>
    </div>
    <div class="field" id="ce-minbox" ${tmSel ? '' : 'hidden'}><label>Minutos</label>
      <div class="bh-chips" id="ce-min">${[15, 30, 45, 60].map(m => `<button type="button" class="bh-chip ${minSel === m ? 'on' : ''}" data-m="${m}">${m === 60 ? 'Hora completa' : m + ' min'}</button>`).join('')}
        <input type="number" id="ce-minx" min="1" max="60" step="1" placeholder="otro" value="${[15, 30, 45, 60].includes(minSel) ? '' : minSel}" style="width:80px"></div>
    </div>
    <div class="field"><label>Nota (opcional)</label><input type="text" id="ce-nota" value="${C.esc(r.nota || '')}" placeholder="Ej: máquina 3, cambio de aguja…"></div>
    <div class="modal-actions">
      ${r.unidades != null || r.tm_causa ? '<button class="btn ghost danger" id="ce-borrar">Borrar</button>' : ''}
      <button class="btn ghost" data-act="closeModal">Cancelar</button>
    </div>`)
  const inp = document.getElementById('ce-u'); setTimeout(() => { inp.focus(); inp.select() }, 50)
  const marcar = () => {
    document.querySelectorAll('#ce-tm .bh-chip').forEach(x => x.classList.toggle('on', x.dataset.c === tmSel))
    document.getElementById('ce-otra').value = CAT.causas.some(c => !c.rapida && c.codigo === tmSel) ? tmSel : ''
    document.getElementById('ce-minbox').hidden = !tmSel
    document.querySelectorAll('#ce-min .bh-chip').forEach(x => x.classList.toggle('on', +x.dataset.m === minSel))
    revisar()
  }
  document.getElementById('ce-tm').addEventListener('click', e => { const x = e.target.closest('[data-c]'); if (!x) return; tmSel = tmSel === x.dataset.c ? '' : x.dataset.c; marcar() })
  document.getElementById('ce-otra').addEventListener('change', e => { tmSel = e.target.value; marcar() })
  document.getElementById('ce-min').addEventListener('click', e => { const x = e.target.closest('[data-m]'); if (!x) return; minSel = +x.dataset.m; document.getElementById('ce-minx').value = ''; marcar() })
  document.getElementById('ce-minx').addEventListener('input', e => { const v = Math.max(1, Math.min(60, +e.target.value || 0)); if (v) { minSel = v; marcar() } })
  // Cantidad rara: si pasa del 150 % de la meta de esa hora (descontando el tiempo muerto),
  // se avisa y hay que tocar Guardar otra vez para confirmar. Casi siempre es un dedo de más (150 en vez de 15).
  const metaH = b.meta_hora && !sinHoras(b) ? +b.meta_hora * (b.pareja ? 1 : (+a.factor || 1)) : null
  let confirmada = null
  const revisar = () => {
    const uv = inp.value === '' ? null : +inp.value
    const tmMin = tmSel && (causa(tmSel) || {}).tipo !== 'tardanza' ? minSel : 0
    const esperado = metaH ? metaH * Math.max(0, 60 - tmMin) / 60 : null
    const pct = uv && esperado ? uv / esperado : uv && metaH ? Infinity : null
    const al = document.getElementById('ce-alerta')
    const rara = pct != null && pct > 1.5
    al.hidden = !rara
    if (rara) al.innerHTML = `⚠ <b>${C.fmt0(uv)}</b> es ${pct === Infinity ? 'mucho más de lo posible' : `el <b>${Math.round(pct * 100)} %</b>`} de la meta de esta hora (${C.fmt(esperado || 0, 1)}). Revisa que esté bien escrito.${confirmada === uv ? '' : ' Si es correcto, toca Guardar otra vez.'}`
    return { uv, rara }
  }
  inp.addEventListener('input', () => { confirmada = null; revisar() })
  revisar()
  const guardar = () => {
    const { uv: crudo, rara } = revisar()
    if (rara && confirmada !== crudo) { confirmada = crudo; revisar(); inp.focus(); inp.select(); return false }
    const uv = inp.value === '' ? null : Math.max(0, +inp.value)
    const nota = document.getElementById('ce-nota').value.trim()
    if (uv == null && !tmSel && !nota) { borrar(); return true }
    // En pareja (revisión) la cantidad es de las dos personas: se guarda igual para ambas.
    pareja.forEach(id => cambio('bh_registros', 'upsert', { asignacion_id: id, hora: h, turno_id: T.turno.id, unidades: uv, tm_causa: tmSel || null, tm_minutos: tmSel ? minSel : null, nota, updated_at: new Date().toISOString() }))
    return true
  }
  const pareja = b.pareja ? T.asig.filter(x => x.bloque_id === b.id).map(x => x.id) : [asigId]
  const borrar = () => pareja.forEach(id => { if (T.regs.has(id + '|' + h)) cambio('bh_registros', 'delete', { asignacion_id: id, hora: h }) })
  document.getElementById('ce-ok').addEventListener('click', () => { if (!guardar()) return; C.closeModal(); pintarTurno() })
  document.getElementById('ce-sig').addEventListener('click', () => {
    if (!guardar()) return
    C.closeModal(); pintarTurno()
    // Siguiente persona del mismo bloque en la misma hora; si era la última, el primero del siguiente bloque.
    // (De una pareja solo se pasa por la primera; los que van al cierre o por promedio no tienen casillas.)
    const orden = T.bloques.filter(x => x.hoja_id === b.hoja_id && !sinHoras(x)).sort((x, y) => x.orden - y.orden)
      .flatMap(x => { const l = T.asig.filter(y => y.bloque_id === x.id).sort((p, q) => p.orden - q.orden); return x.pareja ? l.slice(0, 1) : l })
    const i = orden.findIndex(x => x.id === asigId)
    if (orden[i + 1]) modalCelda(orden[i + 1].id, h)
  })
  const bb = document.getElementById('ce-borrar'); if (bb) bb.addEventListener('click', () => { borrar(); C.closeModal(); pintarTurno() })
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') document.getElementById('ce-sig').click() })
}

/* ---------- referencia, operación, personas ---------- */
// Pedidos cargados desde el Excel (Métodos y Tiempos → Cargar archivos): pedido → código.
let PEDIDOS = null
async function cargarPedidos() {
  if (PEDIDOS) return PEDIDOS
  const out = []
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await C.supabase.from('pedidos').select('planeador, pedido, codigo, cliente, referencia, cantidad, saldo, estado, origen, recibido, entrega').range(desde, desde + 999)
    if (error || !data) break
    out.push(...data); if (data.length < 1000) break
  }
  // Un pedido puede venir de los dos archivos: se deja uno (primero el de la base de pedidos)
  // y lo que le falte se completa con el otro (la descripción, la más completa).
  const m = new Map(); out.sort((a, b) => (a.origen === 'bdd' ? 0 : 1) - (b.origen === 'bdd' ? 0 : 1)).forEach(x => {
    const y = m.get(x.planeador); if (!y) { m.set(x.planeador, { ...x }); return }
    Object.keys(x).forEach(k => { if (y[k] == null || y[k] === '') y[k] = x[k] })
    if ((x.referencia || '').length > (y.referencia || '').length) y.referencia = x.referencia
  })
  PEDIDOS = [...m.values()]
  return PEDIDOS
}

// Agregar referencia: se busca por número de pedido (pedidos cargados en Cargar archivos).
// Si el pedido no está, se agrega con la referencia y queda anotado el número que escribieron.
// Cambiar el código de una referencia que ya existe sí busca por código.
function modalReferencia(hojaEditar) {
  const cods = C.m1.codigos()
  const he = hojaEditar ? T.hojas.find(h => h.id === hojaEditar) : null
  // El código va amarrado al pedido: al cambiar, se busca el pedido y el código sale de él.
  let modo = 'pedido', pedidoManual = ''
  C.openModal(`<h3>${he ? 'Cambiar pedido de la referencia' : 'Agregar referencia'}</h3>
    <div class="hint" id="rf-hint" style="color:var(--muted);font-size:12.5px"></div>
    <input class="search" style="width:100%;margin-top:10px" type="search" id="rf-q" autocomplete="off">
    <div class="hlist" id="rf-res"></div>`, true)
  const linea = T.turno.linea
  const pillTiempos = cod => C.m1.tiemposOf(cod).length ? '<span class="pill si">Con tiempos</span>' : '<span class="pill no">Sin estudio</span>'
  const ponerModo = m => {
    modo = m
    const q = document.getElementById('rf-q')
    q.value = ''; q.inputMode = m === 'pedido' ? 'numeric' : 'text'
    q.placeholder = m === 'pedido' ? 'Número de pedido (ej: 8868)' : 'Buscar código o cliente…'
    const hoy = he ? `Hoy: pedido <b>${C.esc(he.pedido || 'sin pedido')}</b> · código <b class="mono">${C.esc(he.codigo)}</b>. Se conservan las operaciones, personas y horas registradas; si el código cambia, las metas de Métodos y Tiempos se recalculan.<br>` : ''
    document.getElementById('rf-hint').innerHTML = hoy + (he && m === 'pedido' ? 'Escribe el <b>número de pedido</b> correcto.'
      : m === 'pedido' ? 'Escribe el <b>número de pedido</b> que se va a trabajar. Si cambian de pedido en el turno, se agrega otra referencia.'
      : `El pedido <b>${C.esc(pedidoManual || '—')}</b> no está cargado: escoge la referencia (código del saco). El número de pedido queda anotado.`)
    draw(''); setTimeout(() => q.focus(), 50)
  }
  const draw = q => {
    const n = q.trim().toLowerCase(), res = document.getElementById('rf-res')
    if (modo === 'pedido') {
      if (!PEDIDOS) { res.innerHTML = '<div class="muted" style="padding:10px">Cargando pedidos…</div>'; return }
      const peds = /^\d{3,}/.test(n) ? PEDIDOS.filter(x => x.planeador.startsWith(n) || x.pedido === n).slice(0, 15) : []
      res.innerHTML = peds.length ? `<table><tbody>${peds.map(x => `<tr>
        <td><b class="mono">${C.esc(x.planeador)}</b><div class="muted" style="font-size:11px">${x.cantidad ? C.fmt0(x.cantidad) + ' und' : ''}</div></td>
        <td class="codecell">${C.esc(x.codigo)}<div class="muted" style="font-size:11px">${C.esc(x.cliente)}</div></td>
        <td>${pillTiempos(x.codigo)}</td>
        <td><button class="btn sm go" data-ref="${C.esc(x.codigo)}" data-ped="${C.esc(x.planeador)}">Elegir</button></td></tr>`).join('')}</tbody></table>`
        : /^\d{3,}/.test(n) ? `<div class="empty" style="padding:14px">No encontramos el pedido <b>${C.esc(q.trim())}</b>.<div style="margin-top:10px"><button class="btn go" id="rf-manual">Agregar con la referencia</button></div></div>`
        : '<div class="muted" style="padding:10px">Escribe al menos 3 números del pedido.</div>'
      const bm = document.getElementById('rf-manual'); if (bm) bm.addEventListener('click', () => { pedidoManual = q.trim(); ponerModo('codigo') })
      return
    }
    const lista = cods.filter(c => !n || (c.codigo + ' ' + c.cliente + ' ' + (c.descripcion || '')).toLowerCase().includes(n))
      .sort((a, b) => (b.linea && linea.startsWith(b.linea) ? 1 : 0) - (a.linea && linea.startsWith(a.linea) ? 1 : 0)).slice(0, 120)
    res.innerHTML = `<table><tbody>${lista.map(c => `<tr>
      <td class="codecell">${C.esc(c.codigo)}</td><td class="muted" style="font-size:12px">${C.esc(c.cliente)}</td>
      <td>${pillTiempos(c.codigo)}</td>
      <td><button class="btn sm go" data-ref="${C.esc(c.codigo)}" data-ped="${C.esc(pedidoManual)}">Elegir</button></td></tr>`).join('') || '<tr><td class="empty">Sin resultados</td></tr>'}</tbody></table>`
  }
  ponerModo(modo)
  document.getElementById('rf-q').addEventListener('input', e => draw(e.target.value))
  cargarPedidos().then(() => { const q = document.getElementById('rf-q'); if (q) draw(q.value) }).catch(() => {})
  document.getElementById('rf-res').addEventListener('click', e => {
    const x = e.target.closest('[data-ref]'); if (!x) return
    if (he) {
      const nuevo = x.dataset.ref, ped = x.dataset.ped || null
      cambio('bh_hojas', 'upsert', { ...he, codigo: nuevo, pedido: ped })
      if (nuevo === he.codigo) { C.closeModal(); pintarTurno(); C.toast(`Pedido cambiado a ${ped || '—'}.`); return }
      // Las metas del estudio dependen del código: se recalculan; si el código nuevo
      // no tiene esa operación estudiada, la meta se conserva como manual.
      const sinEstudio = []
      T.bloques.filter(b => b.hoja_id === he.id && b.meta_origen === 'estudio').forEach(b => {
        const m = metaEstudio(nuevo, b.operacion)
        if (m != null) cambio('bh_bloques', 'upsert', { ...b, meta_hora: m })
        else { cambio('bh_bloques', 'upsert', { ...b, meta_origen: 'manual' }); sinEstudio.push(b.operacion) }
      })
      C.closeModal(); pintarTurno()
      C.toast(sinEstudio.length ? `Pedido cambiado (código nuevo). Sin estudio en el código nuevo (quedan con meta manual): ${sinEstudio.join(', ')}.` : `Pedido cambiado a ${ped || '—'} (código ${nuevo}).`)
      return
    }
    const fila = { id: uid(), turno_id: T.turno.id, codigo: x.dataset.ref, pedido: x.dataset.ped || null, orden: T.hojas.length }
    cambio('bh_hojas', 'upsert', fila)
    hojaActual = fila.id; vistaTurno = 'hojas'
    C.closeModal(); pintarTurno()
    modalOperacion()
  })
}

function modalOperacion(bloqueId) {
  const hoja = T.hojas.find(h => h.id === hojaActual); if (!hoja) return
  const b = bloqueId ? T.bloques.find(x => x.id === bloqueId) : null
  const delCodigo = [...new Set(C.m1.tiemposOf(hoja.codigo).map(r => r.op))]
  const tipo = n => C.m1.tipoOf(n)
  const resto = C.m1.opList().map(o => o.nombre).filter(n => !delCodigo.includes(n) && n !== LIDER)
  // Las operaciones que ya están en esta referencia no se repiten (salvo la que se está editando). Manguita va aparte.
  const ya = new Set(T.bloques.filter(x => x.hoja_id === hoja.id && x.area !== MANGUITA && !esMesa(x) && (!b || x.id !== b.id)).map(x => x.operacion))
  delCodigo.sort((x, y) => (tipo(x) === 'Costura' ? 0 : 1) - (tipo(y) === 'Costura' ? 0 : 1))
  // Se puede escribir para buscar: la lista se filtra (sin importar tildes ni mayúsculas).
  const sinTilde = t => String(t).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  const opciones = filtro => {
    const f = sinTilde(filtro || ''), ok = n => !f || sinTilde(n).includes(f)
    const d = delCodigo.filter(ok), r = resto.filter(ok)
    return (d.length ? `<optgroup label="De esta referencia (con meta de Métodos y Tiempos)">${d.map(n => `<option ${ya.has(n) ? 'disabled' : ''}>${C.esc(n)}</option>`).join('')}</optgroup>` : '')
      + (r.length ? `<optgroup label="Otras operaciones (meta manual)">${r.map(n => `<option ${ya.has(n) ? 'disabled' : ''}>${C.esc(n)}</option>`).join('')}</optgroup>` : '')
  }
  C.openModal(`<h3>${b ? 'Editar operación' : 'Agregar operación'}</h3>
    <div class="field"><label>Operación</label>
      <input type="search" id="op-q" class="search" style="width:100%;margin-bottom:6px" placeholder="Escribe para buscar (ej: tapa, reata, cierre)…" autocomplete="off">
      <select id="op-sel" size="6" style="width:100%">${opciones('')}</select></div>
    ${b ? '<div class="hint" style="color:var(--muted);font-size:12px;margin:-4px 0 10px">Si cambias la operación, las personas y sus horas registradas pasan a la nueva.</div>' : ''}
    <div class="field"><label>Meta (obligatoria)</label><div class="bh-chips" id="op-tipo"></div></div>
    <div class="field" id="op-metabox"><label>Meta por hora (sacos)</label><input type="number" id="op-meta" min="0" step="0.1" inputmode="decimal" placeholder="Ej: 25"></div>
    <div class="hint" id="op-hint" style="color:var(--muted);font-size:12.5px"></div>
    <div class="modal-actions"><button class="btn ghost" data-act="closeModal">Cancelar</button><button class="btn go" id="op-ok">${b ? 'Guardar' : 'Agregar'}</button></div>`)
  const sel = document.getElementById('op-sel'), meta = document.getElementById('op-meta'), hint = document.getElementById('op-hint')
  const op = () => sel.value
  // Patinador, soplado y perforación de bafles van con la meta de la línea (al cierre), sin preguntar meta.
  // Pie de máquina va con el promedio del DD5. Revisión va en pareja, con su meta por hora.
  let tipoMeta = b ? b.meta_origen : null
  const refrescar = (cambioOp) => {
    const n = op(), m = metaEstudio(hoja.codigo, n)
    const fijo = vaAlCierre(n) ? 'turno' : n === PIE ? 'promedio' : null
    if (fijo) tipoMeta = fijo
    else {
      if (cambioOp || !tipoMeta || sinHoras({ meta_origen: tipoMeta })) tipoMeta = m != null ? 'estudio' : 'manual'
      if (tipoMeta === 'estudio' && m == null) tipoMeta = 'manual'
    }
    const opciones = fijo === 'turno' ? [['turno', `Meta del turno · ${C.fmt0(T.turno.meta_turno || 0)}`]]
      : fijo === 'promedio' ? [['promedio', 'Promedio del DD5']]
      : [m != null ? ['estudio', `Métodos y Tiempos · ${C.fmt(m, 1)}/h`] : null, ['manual', 'Manual']].filter(Boolean)
    document.getElementById('op-tipo').innerHTML = opciones.map(([v, t]) => `<button type="button" class="bh-chip ${tipoMeta === v ? 'on' : ''}" data-t="${v}">${C.esc(t)}</button>`).join('')
    document.getElementById('op-metabox').hidden = tipoMeta !== 'manual'
    if (tipoMeta === 'manual' && (cambioOp || meta.value === '')) meta.value = b && b.meta_origen === 'manual' && b.meta_hora != null ? b.meta_hora : ''
    hint.innerHTML = tipoMeta === 'estudio' ? 'Meta del estudio de Métodos y Tiempos para esta referencia.'
      : tipoMeta === 'turno' ? 'Va con la meta de la línea: solo agrega los nombres. Se califica al terminar con lo fabricado del turno ÷ meta del turno.'
      : tipoMeta === 'promedio' ? 'Máximo 2 personas. Su eficiencia es la eficiencia promedio del DD5 en el turno.'
      : m != null ? 'Meta escrita a mano: vale solo para este turno.' : 'Esta operación no tiene tiempo estudiado para esta referencia: escribe la meta (vale solo para este turno).'
    if (esRevision(n) && !b) {
      document.getElementById('op-tipo').innerHTML = '<span class="pill man">Meta del turno repartida por mesas</span>'
      document.getElementById('op-metabox').hidden = true
      hint.innerHTML = `<b>Revisión es de todo el turno</b> (todas las referencias). Al seguir eliges 1, 2 o 3 mesas, cada una en pareja, y repartes la meta del turno entre ellas.${mesasDe().length ? ' Este turno ya tiene mesas: se abren para editarlas.' : ''}`
    } else if (esPareja(n)) hint.innerHTML += ` <b>${C.esc(n)} va en pareja:</b> 2 personas, una sola cantidad por hora para las dos y las dos quedan con la misma eficiencia (la meta es de la pareja).`
  }
  document.getElementById('op-tipo').addEventListener('click', e => { const x = e.target.closest('[data-t]'); if (!x) return; tipoMeta = x.dataset.t; refrescar(false); if (tipoMeta === 'manual') meta.focus() })
  if (b) sel.value = b.operacion
  else { const primera = [...sel.options].find(o => !o.disabled); if (primera) sel.value = primera.value }
  sel.addEventListener('change', () => refrescar(true))
  const q = document.getElementById('op-q')
  q.addEventListener('input', () => {
    const antes = sel.value
    sel.innerHTML = opciones(q.value)
    const sigue = [...sel.options].find(o => o.value === antes && !o.disabled)
    const primera = sigue || [...sel.options].find(o => !o.disabled)
    sel.value = primera ? primera.value : ''
    if (sel.value !== antes) refrescar(true)
  })
  if (!b) setTimeout(() => q.focus(), 50)
  refrescar(false)
  document.getElementById('op-ok').addEventListener('click', () => {
    const nombre = op(); if (!nombre) { C.toast('Elige la operación.'); return }
    // Revisión nueva: va por mesas del turno.
    if (esRevision(nombre) && !b) { C.closeModal(); modalMesas(); return }
    let mv = null
    if (tipoMeta === 'estudio') mv = metaEstudio(hoja.codigo, nombre)
    else if (tipoMeta === 'manual') {
      mv = meta.value === '' ? null : +meta.value
      if (!mv || mv <= 0) { C.toast('Escribe la meta por hora: sin meta no se puede medir.'); meta.focus(); return }
    } else if (tipoMeta === 'turno' && !T.turno.meta_turno) { C.toast('Primero escribe la meta del turno (arriba, en ✎).'); return }
    const origen = tipoMeta
    const extra = { pareja: esPareja(nombre), ref: origen === 'promedio' ? 'DD5' : null }
    if (b) cambio('bh_bloques', 'upsert', { ...b, operacion: nombre, meta_hora: mv, meta_origen: origen, ...extra })
    else {
      const fila = { id: uid(), turno_id: T.turno.id, hoja_id: hoja.id, operacion: nombre, meta_hora: mv, meta_origen: origen, ...extra, orden: T.bloques.filter(x => x.hoja_id === hoja.id).length }
      cambio('bh_bloques', 'upsert', fila)
      C.closeModal(); pintarTurno()
      // Con el DD5, al terminar de elegir su gente se ofrece agregar el pie de máquina.
      const despues = nombre === 'DD5' && !T.bloques.some(x => x.hoja_id === hoja.id && x.operacion === PIE) ? () => ofrecerPie(hoja) : null
      const previa = personasDeReferenciaAnterior(hoja, nombre)
      if (previa) modalMismasPersonas(fila.id, previa, despues); else modalPersonas(fila.id, despues)
      return
    }
    C.closeModal(); pintarTurno()
  })
}

/* ---------- prioridad al escoger personas ---------- */
// Primero las programadas en este turno ese día, luego las del grupo del supervisor
// (y FIJO, que rotan), luego las de la línea. Novedades (VAC, INCP, LNR…) van al final.
// La programación se carga en Métodos y Tiempos → Cargar archivos.
const NOVEDAD = { VAC: 'Vacaciones', INCP: 'Incapacidad', LNR: 'Licencia', LR: 'Licencia', SUS: 'Suspensión' }
function gruposDe(...cedulas) {
  const grupos = new Set(CAT.operarios.map(o => o.grupo).filter(Boolean))
  const tokens = cedulas.filter(Boolean).flatMap(c => { const s = CAT.supervisores.find(x => x.cedula === c); return s ? s.nombre.toUpperCase().split(/\s+/).map(t => t.slice(0, 4)) : [] })
  // El grupo es el nombre de pila del supervisor (PETRA = Petrona); las MAQ 1 a 4 son de Kewil.
  return new Set([...grupos].filter(g => tokens.includes(g.slice(0, 4)) || (/^MAQ/.test(g) && tokens.includes('KEWI'))))
}
async function prioridadPersonas() {
  const prog = new Map()
  try { const { data } = await C.supabase.from('programacion').select('cedula, turno').eq('fecha', T.turno.fecha); (data || []).forEach(r => prog.set(r.cedula, r.turno)) } catch (e) {}
  const grupos = gruposDe(T.turno.supervisor_cedula, T.turno.supervisor2_cedula), linea = T.turno.linea, turno = String(T.turno.turno).toUpperCase()
  const puntaje = o => {
    const t = prog.get(o.cedula)
    if (t && NOVEDAD[t]) return -10
    return (t === turno ? 8 : 0) + (grupos.has(o.grupo) ? 4 : o.grupo === 'FIJO' ? 1 : 0) + (o.linea === linea ? 2 : 0)
  }
  const etiquetas = o => {
    const t = prog.get(o.cedula), out = []
    if (t && NOVEDAD[t]) out.push(`<span class="pill no">${NOVEDAD[t]}</span>`)
    else if (t === turno) out.push('<span class="pill si">Programado en este turno</span>')
    else if (t) out.push(`<span class="pill man">Programado T${C.esc(t)}</span>`)
    if (grupos.has(o.grupo)) out.push(`<span class="pill inc">Grupo ${C.esc(o.grupo.charAt(0) + o.grupo.slice(1).toLowerCase())}</span>`)
    return out.join(' ')
  }
  return { puntaje, etiquetas }
}

// Cambio de referencia en el turno: la misma operación de la referencia anterior
// suele seguir con la misma gente. Devuelve { hoja, asig } o null.
function personasDeReferenciaAnterior(hoja, operacion) {
  const antes = T.hojas.filter(h => h.id !== hoja.id && (h.orden ?? 0) <= (hoja.orden ?? 0)).sort((a, b) => (b.orden ?? 0) - (a.orden ?? 0))
  for (const h of antes) {
    const b = T.bloques.find(x => x.hoja_id === h.id && x.operacion === operacion && x.area !== MANGUITA)
    const asig = b ? T.asig.filter(a => a.bloque_id === b.id).sort((p, q) => p.orden - q.orden) : []
    if (asig.length) return { hoja: h, asig }
  }
  return null
}
function modalMismasPersonas(bloqueId, previa, despues) {
  const b = T.bloques.find(x => x.id === bloqueId); if (!b) return
  const elegidos = new Set(previa.asig.map(a => a.cedula))
  C.openModal(`<h3>¿Las mismas personas?</h3>
    <div class="hint" style="color:var(--muted);font-size:13px;margin-bottom:10px">En <b class="mono">${C.esc(previa.hoja.codigo)}</b> estaban estas personas en <b>${C.esc(b.operacion)}</b>. Quita a quien no siga y agrégalas de una vez.</div>
    <div class="hlist" id="mp-res"><table><tbody>${previa.asig.map(a => `<tr class="bh-pick on" data-ced="${C.esc(a.cedula)}">
      <td style="width:30px"><input type="checkbox" checked tabindex="-1"></td>
      <td>${C.esc(opNombre(a.cedula))}${+a.factor < 1 ? ` <span class="muted" style="font-size:11.5px">· meta al ${Math.round(a.factor * 100)} %</span>` : ''}</td></tr>`).join('')}</tbody></table></div>
    <div class="modal-actions" style="justify-content:space-between">
      <button class="btn ghost" id="mp-otras">Elegir otras personas</button>
      <button class="btn go" id="mp-ok">Agregar (${elegidos.size})</button>
    </div>`)
  document.getElementById('mp-res').addEventListener('click', e => {
    const tr = e.target.closest('[data-ced]'); if (!tr) return
    const c = tr.dataset.ced; elegidos.has(c) ? elegidos.delete(c) : elegidos.add(c)
    tr.classList.toggle('on', elegidos.has(c)); tr.querySelector('input').checked = elegidos.has(c)
    document.getElementById('mp-ok').textContent = `Agregar (${elegidos.size})`
  })
  document.getElementById('mp-otras').addEventListener('click', () => { C.closeModal(); modalPersonas(bloqueId, despues) })
  document.getElementById('mp-ok').addEventListener('click', () => {
    if (elegidos.size > MAX_PERSONAS(b)) { C.toast(`${b.operacion} es de máximo ${MAX_PERSONAS(b)} personas.`); return }
    let orden = T.asig.filter(a => a.bloque_id === b.id).length
    // Siguen en la misma operación: se conserva el ajuste de meta que tenían.
    previa.asig.filter(a => elegidos.has(a.cedula)).forEach(a =>
      cambio('bh_asignaciones', 'upsert', { id: uid(), turno_id: T.turno.id, bloque_id: b.id, cedula: a.cedula, orden: orden++, factor: +a.factor || 1 }))
    C.closeModal(); pintarTurno()
    C.toast(`${elegidos.size} persona(s) agregadas a ${b.operacion}.`)
    if (despues) despues()
  })
}

function modalPersonas(bloqueId, despues) {
  const b = T.bloques.find(x => x.id === bloqueId); if (!b) return
  const ya = new Set(T.asig.filter(a => a.bloque_id === b.id).map(a => a.cedula))
  const enTurno = new Set(T.asig.map(a => a.cedula))
  const elegidos = new Set()
  const cupo = MAX_PERSONAS(b) - ya.size
  C.openModal(`<h3>Personas en ${C.esc(nombreBloque(b))}</h3>
    ${Number.isFinite(cupo) ? `<div class="hint" style="color:var(--muted);font-size:12.5px;margin-bottom:8px">${b.pareja ? 'Va en pareja: ' : ''}máximo ${MAX_PERSONAS(b)} personas${ya.size ? ` (ya hay ${ya.size})` : ''}.</div>` : ''}
    <input class="search" style="width:100%" type="search" id="pe-q" placeholder="Buscar por nombre o cédula…" autocomplete="off">
    <div class="hlist" id="pe-res"></div>
    <div class="modal-actions" style="justify-content:space-between">
      <button class="btn ghost" id="pe-nueva">+ Persona nueva</button>
      <span><button class="btn ghost" data-act="closeModal">Cancelar</button> <button class="btn go" id="pe-ok">Agregar (0)</button></span>
    </div>`, true)
  const linea = T.turno.linea
  let prio = { puntaje: o => (o.linea === linea ? 2 : 0), etiquetas: () => '' }
  const draw = q => {
    const n = q.trim().toLowerCase()
    const lista = CAT.operarios.filter(o => o.activo && !ya.has(o.cedula) && (!n || (o.nombre + ' ' + o.cedula).toLowerCase().includes(n)))
      .sort((x, y) => (prio.puntaje(y) - prio.puntaje(x)) || x.nombre.localeCompare(y.nombre)).slice(0, 150)
    document.getElementById('pe-res').innerHTML = `<table><tbody>${lista.map(o => `<tr class="bh-pick ${elegidos.has(o.cedula) ? 'on' : ''}" data-ced="${C.esc(o.cedula)}">
      <td style="width:30px"><input type="checkbox" ${elegidos.has(o.cedula) ? 'checked' : ''} tabindex="-1"></td>
      <td>${C.esc(nombreCorto(o.nombre))}<div class="muted" style="font-size:11.5px">${C.esc(o.nombre)}</div><div style="margin-top:2px">${prio.etiquetas(o)}</div></td>
      <td class="muted" style="font-size:12px">${C.esc(lineaTxt(o.linea))}<br>${C.esc(o.operacion_base || '')}</td>
      <td>${enTurno.has(o.cedula) ? '<span class="pill inc">Ya en el turno</span>' : ''}</td></tr>`).join('') || '<tr><td class="empty">Sin resultados</td></tr>'}</tbody></table>`
  }
  draw('')
  prioridadPersonas().then(p => { prio = p; const q2 = document.getElementById('pe-q'); if (q2) draw(q2.value) })
  const q = document.getElementById('pe-q'); setTimeout(() => q.focus(), 50)
  q.addEventListener('input', e => draw(e.target.value))
  document.getElementById('pe-res').addEventListener('click', e => {
    const tr = e.target.closest('[data-ced]'); if (!tr) return
    const c = tr.dataset.ced; elegidos.has(c) ? elegidos.delete(c) : elegidos.add(c)
    tr.classList.toggle('on', elegidos.has(c)); tr.querySelector('input').checked = elegidos.has(c)
    document.getElementById('pe-ok').textContent = `Agregar (${elegidos.size})`
  })
  document.getElementById('pe-ok').addEventListener('click', async () => {
    if (elegidos.size > cupo) { C.toast(`${b.operacion} es de máximo ${MAX_PERSONAS(b)} personas.`); return }
    let orden = T.asig.filter(a => a.bloque_id === b.id).length
    const lista = [...elegidos]
    C.closeModal()
    // Polivalencia: si la persona ya trabaja en OTRA operación del turno, se pregunta cómo ponderar su meta.
    // Si es la misma operación en otra referencia, conserva el ajuste que tenía.
    // (No aplica a pareja, al cierre, promedio ni manguita: ahí la meta es la del grupo o de cada operación.)
    const opDe = a => (T.bloques.find(x => x.id === a.bloque_id) || {}).operacion
    for (const ced of lista) {
      const suyas = T.asig.filter(a => a.cedula === ced && a.bloque_id !== b.id)
      const misma = suyas.find(a => opDe(a) === b.operacion)
      const factor = sinHoras(b) || b.pareja || b.area === MANGUITA ? 1 : misma ? (+misma.factor || 1) : suyas.length ? await preguntarFactor(ced, b) : 1
      cambio('bh_asignaciones', 'upsert', { id: uid(), turno_id: T.turno.id, bloque_id: b.id, cedula: ced, orden: orden++, factor })
    }
    C.closeModal(); pintarTurno()
    if (despues) despues()
  })
  document.getElementById('pe-nueva').addEventListener('click', () => modalPersonaNueva(ced => {
    cambio('bh_asignaciones', 'upsert', { id: uid(), turno_id: T.turno.id, bloque_id: b.id, cedula: ced, orden: T.asig.filter(a => a.bloque_id === b.id).length })
    pintarTurno()
  }, linea))
}

/* ---------- pie de máquina (con el DD5) ---------- */
function agregarPie(hoja) {
  let b = T.bloques.find(x => x.hoja_id === hoja.id && x.operacion === PIE)
  if (!b) {
    b = { id: uid(), turno_id: T.turno.id, hoja_id: hoja.id, operacion: PIE, meta_hora: null, meta_origen: 'promedio', ref: 'DD5', pareja: false, area: null, orden: T.bloques.filter(x => x.hoja_id === hoja.id).length }
    cambio('bh_bloques', 'upsert', b)
  }
  pintarTurno(); modalPersonas(b.id)
}
function ofrecerPie(hoja) {
  C.openModal(`<h3>Pie de máquina</h3>
    <div class="hint" style="color:var(--muted);font-size:13px;margin-bottom:10px">¿Agregas a las personas de <b>pie de máquina</b> del DD5? Son máximo 2 y van con la eficiencia promedio del DD5 en el turno.</div>
    <div class="modal-actions"><button class="btn ghost" data-act="closeModal">Ahora no</button><button class="btn go" id="pm-ok">Agregar pie de máquina</button></div>`)
  document.getElementById('pm-ok').addEventListener('click', () => { C.closeModal(); agregarPie(hoja) })
}

/* ---------- manguita ---------- */
// Agregar a una persona (o una operación más a alguien que ya está): persona, operación y meta.
function modalManguita(cedFija, bloqueEditar) {
  // En la línea Manguita la hoja interna se crea al guardar (si se cancela no queda nada).
  const enLinea = esManguita(T.turno.linea)
  let hoja = enLinea ? hojaManguita(false) : T.hojas.find(h => h.id === hojaActual)
  if (!hoja && !enLinea) return
  let ced = cedFija || (bloqueEditar && (T.asig.find(a => a.bloque_id === bloqueEditar.id) || {}).cedula) || null
  const ops = C.m1.opList().map(o => o.nombre).filter(n => n !== LIDER && n !== PIE)
  C.openModal(`<h3>${bloqueEditar ? 'Cambiar operación' : 'Manguita'}${ced ? ' · ' + C.esc(opNombre(ced)) : ''}</h3>
    ${ced ? '' : `<div class="field"><label>Persona</label>
      <input class="search" style="width:100%" type="search" id="mg-q" placeholder="Buscar por nombre o cédula…" autocomplete="off">
      <div class="hlist" id="mg-res" style="max-height:28vh"></div></div>`}
    <div class="field"><label>Operación</label><input type="text" id="mg-op" list="mg-ops" placeholder="Ej: preparación válvula descarga, bolsillo, carterita…" value="${bloqueEditar ? C.esc(bloqueEditar.operacion) : ''}" autocomplete="off" style="width:100%">
      <datalist id="mg-ops">${ops.map(n => `<option value="${C.esc(n)}">`).join('')}</datalist></div>
    <div class="field"><label>Meta por hora</label><input type="number" id="mg-meta" min="0" step="0.1" inputmode="decimal" placeholder="Ej: 40" value="${bloqueEditar && bloqueEditar.meta_hora != null ? bloqueEditar.meta_hora : ''}"></div>
    <div class="modal-actions">
      <button class="btn ghost" data-act="closeModal">Cancelar</button>
      ${bloqueEditar ? '' : '<button class="btn" id="mg-otra">Guardar y otra operación</button>'}
      <button class="btn go" id="mg-ok">Guardar</button></div>`, true)
  if (!ced) {
    let prio = { puntaje: () => 0, etiquetas: () => '' }
    const draw = q => {
      const n = q.trim().toLowerCase()
      const lista = CAT.operarios.filter(o => o.activo && (!n || (o.nombre + ' ' + o.cedula).toLowerCase().includes(n)))
        .sort((x, y) => (prio.puntaje(y) - prio.puntaje(x)) || x.nombre.localeCompare(y.nombre)).slice(0, 100)
      document.getElementById('mg-res').innerHTML = `<table><tbody>${lista.map(o => `<tr class="bh-pick ${o.cedula === ced ? 'on' : ''}" data-ced="${C.esc(o.cedula)}">
        <td>${C.esc(nombreCorto(o.nombre))}<div class="muted" style="font-size:11.5px">${C.esc(o.nombre)}</div><div style="margin-top:2px">${prio.etiquetas(o)}</div></td>
        <td class="muted" style="font-size:12px">${C.esc(lineaTxt(o.linea))}</td></tr>`).join('') || '<tr><td class="empty">Sin resultados</td></tr>'}</tbody></table>`
    }
    draw('')
    prioridadPersonas().then(p => { prio = p; const q2 = document.getElementById('mg-q'); if (q2) draw(q2.value) })
    const q = document.getElementById('mg-q'); setTimeout(() => q.focus(), 50)
    q.addEventListener('input', e => draw(e.target.value))
    document.getElementById('mg-res').addEventListener('click', e => { const tr = e.target.closest('[data-ced]'); if (!tr) return; ced = ced === tr.dataset.ced ? null : tr.dataset.ced; draw(q.value); if (ced) document.getElementById('mg-op').focus() })
  } else setTimeout(() => document.getElementById('mg-op').focus(), 50)
  const guardar = () => {
    const nombre = document.getElementById('mg-op').value.trim().replace(/\s+/g, ' ')
    const mv = +document.getElementById('mg-meta').value
    if (!ced) { C.toast('Elige a la persona.'); return false }
    if (!nombre) { C.toast('Escribe la operación.'); document.getElementById('mg-op').focus(); return false }
    if (!mv || mv <= 0) { C.toast('Escribe la meta por hora: sin meta no se puede medir.'); document.getElementById('mg-meta').focus(); return false }
    const op = ops.find(n => n.toLowerCase() === nombre.toLowerCase()) || nombre.charAt(0).toUpperCase() + nombre.slice(1)
    if (bloqueEditar) { cambio('bh_bloques', 'upsert', { ...bloqueEditar, operacion: op, meta_hora: mv }); return true }
    if (!hoja) hoja = hojaManguita(true)
    const b = { id: uid(), turno_id: T.turno.id, hoja_id: hoja.id, operacion: op, meta_hora: mv, meta_origen: 'manual', area: MANGUITA, pareja: false, ref: null, orden: T.bloques.filter(x => x.hoja_id === hoja.id).length }
    cambio('bh_bloques', 'upsert', b)
    cambio('bh_asignaciones', 'upsert', { id: uid(), turno_id: T.turno.id, bloque_id: b.id, cedula: ced, orden: 0, factor: 1 })
    return true
  }
  document.getElementById('mg-ok').addEventListener('click', () => { if (guardar()) { C.closeModal(); pintarTurno() } })
  const otra = document.getElementById('mg-otra')
  if (otra) otra.addEventListener('click', () => { if (guardar()) { C.closeModal(); pintarTurno(); modalManguita(ced) } })
}
// Líderes de manguita (máximo 2): van con la eficiencia de las operarias de manguita.
function agregarLider() {
  const hoja = esManguita(T.turno.linea) ? hojaManguita(true) : T.hojas.find(h => h.id === hojaActual); if (!hoja) return
  let b = T.bloques.find(x => x.hoja_id === hoja.id && x.area === MANGUITA && x.operacion === LIDER)
  if (!b) {
    b = { id: uid(), turno_id: T.turno.id, hoja_id: hoja.id, operacion: LIDER, meta_hora: null, meta_origen: 'promedio', ref: MANGUITA, area: MANGUITA, pareja: false, orden: T.bloques.filter(x => x.hoja_id === hoja.id).length }
    cambio('bh_bloques', 'upsert', b)
  }
  modalPersonas(b.id)
}

// Editar una persona dentro de una operación: cambiarla por otra (sus horas
// registradas pasan a la nueva), ajustar su ponderación o quitarla.
function modalEditarPersona(asigId) {
  const a = T.asig.find(x => x.id === asigId); if (!a) return
  const b = T.bloques.find(x => x.id === a.bloque_id)
  const ocupados = new Set(T.asig.filter(x => x.bloque_id === b.id && x.id !== a.id).map(x => x.cedula))
  let elegido = null
  C.openModal(`<h3>${C.esc(opNombre(a.cedula))} · ${C.esc(b.operacion)}</h3>
    ${b.meta_origen !== 'turno' ? `<div class="field"><label>Meta con la que se mide${b.meta_hora ? ` (la de la operación es ${metaTxt(b.meta_hora)}/h)` : ''}</label>
      <div id="ep-f">${chipsFactor(b.meta_hora, +a.factor || 1)}</div></div>` : ''}
    <div class="field"><label>¿Se equivocaron de persona? Cámbiala por otra (se conservan las horas registradas)</label>
      <input class="search" style="width:100%" type="search" id="ep-q" placeholder="Buscar por nombre o cédula…" autocomplete="off">
      <div class="hlist" id="ep-res" style="max-height:30vh"></div></div>
    <div class="modal-actions" style="justify-content:space-between">
      <button class="btn ghost danger" id="ep-quitar">Quitar de esta operación</button>
      <span><button class="btn ghost" data-act="closeModal">Cancelar</button> <button class="btn go" id="ep-ok">Guardar</button></span>
    </div>`, true)
  let factor = +a.factor || 1
  const fbox = document.getElementById('ep-f')
  if (fbox) fbox.addEventListener('click', e => { const x = e.target.closest('[data-f]'); if (!x) return; factor = +x.dataset.f; fbox.querySelectorAll('.bh-chip').forEach(c => c.classList.toggle('on', +c.dataset.f === factor)) })
  const draw = q => {
    const n = q.trim().toLowerCase()
    if (!n) { document.getElementById('ep-res').innerHTML = '<div class="empty" style="padding:12px">Escribe para buscar.</div>'; return }
    const lista = CAT.operarios.filter(o => o.activo && o.cedula !== a.cedula && !ocupados.has(o.cedula) && (o.nombre + ' ' + o.cedula).toLowerCase().includes(n)).slice(0, 60)
    document.getElementById('ep-res').innerHTML = `<table><tbody>${lista.map(o => `<tr class="bh-pick ${elegido === o.cedula ? 'on' : ''}" data-ced="${C.esc(o.cedula)}">
      <td>${C.esc(nombreCorto(o.nombre))}<div class="muted" style="font-size:11.5px">${C.esc(o.nombre)}</div></td><td class="muted" style="font-size:12px">${C.esc(lineaTxt(o.linea))}</td></tr>`).join('') || '<tr><td class="empty">Sin resultados</td></tr>'}</tbody></table>`
  }
  draw('')
  document.getElementById('ep-q').addEventListener('input', e => draw(e.target.value))
  document.getElementById('ep-res').addEventListener('click', e => {
    const tr = e.target.closest('[data-ced]'); if (!tr) return
    elegido = elegido === tr.dataset.ced ? null : tr.dataset.ced
    draw(document.getElementById('ep-q').value)
  })
  document.getElementById('ep-ok').addEventListener('click', () => {
    cambio('bh_asignaciones', 'upsert', { ...a, cedula: elegido || a.cedula, factor })
    C.closeModal(); C.toast(elegido ? `Cambiado por ${opNombre(elegido)}.` : 'Guardado.'); pintarTurno()
  })
  document.getElementById('ep-quitar').addEventListener('click', () => {
    confirmar('Quitar persona', `¿Quitar a <b>${C.esc(opNombre(a.cedula))}</b> de esta operación? Se borran sus horas registradas en ella.`, () => cambio('bh_asignaciones', 'delete', { id: a.id }))
  })
}

function modalEditarTurno() {
  const t = T.turno
  const sups = CAT.supervisores.filter(s => s.activo || s.cedula === t.supervisor_cedula || s.cedula === t.supervisor2_cedula)
  const opt = sel => `<option value="">—</option>` + sups.map(s => `<option value="${C.esc(s.cedula)}" ${s.cedula === sel ? 'selected' : ''}>${C.esc(nombreCorto(s.nombre))}</option>`).join('')
  C.openModal(`<h3>Editar turno</h3>
    <div class="field"><label>Fecha</label><input type="date" id="et-fecha" value="${t.fecha}"></div>
    <div class="field"><label>Turno</label><select id="et-turno">${CAT.turnos.map(x => `<option value="${C.esc(x.codigo)}" ${x.codigo === t.turno ? 'selected' : ''}>${C.esc(turnoTxt(x.codigo))}</option>`).join('')}</select></div>
    <div class="field"><label>Línea</label><select id="et-linea">${LINEAS.map(l => `<option value="${l.v}" ${l.v === t.linea ? 'selected' : ''}>${l.t}</option>`).join('')}</select></div>
    <div class="field"><label>Supervisor</label><select id="et-sup">${opt(t.supervisor_cedula)}</select></div>
    <div class="field"><label>Segundo supervisor (opcional)</label><select id="et-sup2">${opt(t.supervisor2_cedula)}</select></div>
    <div class="field" ${sinMetaTurno(t.linea) ? 'hidden' : ''}><label>Meta del turno (sacos de la línea)</label><input type="number" id="et-meta" inputmode="numeric" min="1" step="1" value="${t.meta_turno ?? ''}"></div>
    <div class="hint" id="et-aviso" style="color:var(--warn);font-size:12.5px"></div>
    <div class="modal-actions"><button class="btn ghost" data-act="closeModal">Cancelar</button><button class="btn go" id="et-ok">Guardar</button></div>`)
  const aviso = document.getElementById('et-aviso')
  document.getElementById('et-turno').addEventListener('change', e => {
    aviso.textContent = e.target.value !== t.turno ? 'Ojo: las horas ya registradas se conservan en el mismo orden (la primera hora sigue siendo la primera del turno nuevo).' : ''
  })
  document.getElementById('et-ok').addEventListener('click', async () => {
    const set = {
      fecha: document.getElementById('et-fecha').value || t.fecha,
      turno: document.getElementById('et-turno').value, linea: document.getElementById('et-linea').value,
      supervisor_cedula: document.getElementById('et-sup').value || null,
      supervisor2_cedula: document.getElementById('et-sup2').value || null,
      meta_turno: +document.getElementById('et-meta').value || null,
    }
    if (!set.supervisor_cedula) { C.toast('Elige el supervisor.'); return }
    if (sinMetaTurno(set.linea)) set.meta_turno = null
    else if (!set.meta_turno || set.meta_turno <= 0) { C.toast('Escribe la meta del turno.'); return }
    // No puede quedar repetido con otro turno de la misma fecha, turno y línea.
    if (set.fecha !== t.fecha || set.turno !== t.turno || set.linea !== t.linea) {
      const { data: otro } = await C.supabase.from('bh_turnos').select('id').match({ fecha: set.fecha, turno: set.turno, linea: set.linea }).maybeSingle()
      if (otro && otro.id !== t.id) { C.toast('Ya existe un turno con esa fecha, turno y línea.'); return }
    }
    const horasAntes = slotsTurno(t.turno, t.fecha).length, horasDespues = slotsTurno(set.turno, set.fecha).length
    if (horasDespues < horasAntes) {
      const fuera = [...T.regs.values()].filter(r => r.hora >= horasDespues && horaRegistrada(r)).length
      if (fuera) { C.toast(`El turno nuevo tiene menos horas y hay ${fuera} registro(s) en las horas que sobran. Bórralos primero.`); return }
    }
    cambio('bh_turnos', 'update', { set, match: { id: t.id } })
    reescalarMesas()
    fechaLista = set.fecha
    C.closeModal(); C.toast('Turno actualizado.'); pintarTurno()
  })
}

// Opciones de meta para quien cambia de operación (polivalencia).
const FACTORES = [[0.3, '30 %', 'Aprendiz'], [0.5, '50 %'], [0.75, '75 %'], [0.9, '90 %'], [1, 'Sin ajuste']]
const metaTxt = v => C.fmt(v, Math.abs(v % 1) > 0.05 ? 1 : 0)
// Botones que muestran la meta por hora en grande y el porcentaje en pequeño.
function chipsFactor(meta, actual, clase) {
  return `<div class="bh-chips bh-fact ${clase || ''}">${FACTORES.map(([v, p, nota]) => `<button type="button" class="bh-chip ${+actual === v ? 'on' : ''}" data-f="${v}">
    <b>${meta ? metaTxt(meta * v) + '/h' : p}</b><small>${v === 1 ? 'Sin ajuste' : p}${nota ? ' · ' + nota : ''}</small></button>`).join('')}</div>`
}

// Pregunta con qué meta medir a alguien que pasa a otra operación en el mismo turno.
// Devuelve el factor: 0.3, 0.5, 0.75, 0.9 o 1 (sin ajuste).
function preguntarFactor(ced, bloque, actual) {
  return new Promise(resolve => {
    const otras = T.asig.filter(a => a.cedula === ced && a.bloque_id !== bloque.id).map(a => {
      const bl = T.bloques.find(x => x.id === a.bloque_id)
      const horasReg = slotsTurno(T.turno.turno, T.turno.fecha).filter(h => horaRegistrada(reg(a.id, h.i))).length
      return `${bl ? bl.operacion : ''}${horasReg ? ` (${horasReg} h)` : ''}`
    })
    C.openModal(`<h3>${C.esc(opNombre(ced))} cambia de operación</h3>
      <div class="hint" style="color:var(--muted);font-size:13px;margin-bottom:12px">Venía en <b>${C.esc(otras.join(', ') || 'otra operación')}</b> y pasa a <b>${C.esc(bloque.operacion)}</b>${bloque.meta_hora ? `, que tiene una meta de <b>${metaTxt(bloque.meta_hora)} por hora</b>` : ''}.
        ¿Con qué meta lo vas a medir?</div>
      ${chipsFactor(bloque.meta_hora, actual, 'bh-factores')}`)
    document.querySelector('.bh-factores').addEventListener('click', e => { const x = e.target.closest('[data-f]'); if (!x) return; resolve(+x.dataset.f) })
    // Si cierran la ventana sin elegir, queda sin ajuste.
    const bg = document.getElementById('modalBg')
    const alCerrar = e => { if (e.target.id === 'modalBg') { bg.removeEventListener('click', alCerrar); resolve(actual || 1) } }
    bg.addEventListener('click', alCerrar)
  })
}

// También la usa el módulo Personal.
export function modalPersonaNueva(alGuardar, lineaDef = '') {
  C.openModal(`<h3>Persona nueva</h3>
    <div class="field"><label>Nombre completo (apellidos y nombres)</label><input id="pn-nom" placeholder="PEREZ GOMEZ JUAN CARLOS"></div>
    <div class="field"><label>Cédula</label><input id="pn-ced" inputmode="numeric" placeholder="Solo números"></div>
    <div class="field"><label>Línea</label><select id="pn-lin">${[...LINEAS, { v: 'CORTE-SS', t: 'Corte' }, { v: 'PRENSA', t: 'Prensa' }, { v: 'LINER', t: 'Liner' }, { v: 'ESTAMPADO SS', t: 'Estampado' }]
      .map(l => `<option value="${l.v}" ${l.v === lineaDef ? 'selected' : ''}>${l.t}</option>`).join('')}</select></div>
    <div class="field"><label>Operación habitual (opcional)</label><input id="pn-op" placeholder="Ej: Pegar tapa"></div>
    <div class="modal-actions"><button class="btn ghost" data-act="closeModal">Cancelar</button><button class="btn go" id="pn-ok">Guardar</button></div>`)
  document.getElementById('pn-ok').addEventListener('click', async () => {
    const nombre = document.getElementById('pn-nom').value.trim().replace(/\s+/g, ' ').toUpperCase()
    const cedula = document.getElementById('pn-ced').value.replace(/\D/g, '')
    if (nombre.split(' ').length < 2) { C.toast('Escribe el nombre completo.'); return }
    if (cedula.length < 5) { C.toast('Escribe la cédula (solo números).'); return }
    const existe = CAT.operarios.find(o => o.cedula === cedula)
    if (existe && existe.activo) { C.toast('Esa cédula ya está registrada: ' + nombreCorto(existe.nombre) + '.'); return }
    const fila = { cedula, nombre, linea: document.getElementById('pn-lin').value, operacion_base: document.getElementById('pn-op').value.trim(), activo: true, updated_at: new Date().toISOString() }
    const { error } = await C.supabase.from('operarios').upsert(fila)
    if (error) { C.toast('No se pudo guardar: ' + error.message); return }
    if (existe) Object.assign(existe, fila); else CAT.operarios.push(fila)
    CAT.operarios.sort((a, b) => a.nombre.localeCompare(b.nombre))
    C.closeModal(); C.toast(existe ? 'Persona reactivada.' : 'Persona agregada.')
    if (alGuardar) alGuardar(cedula)
  })
}

/* ---------- terminar ---------- */
function modalTerminar() {
  const t = T.turno
  const sinRegistro = T.asig.filter(a => !slotsTurno(t.turno, t.fecha).some(h => horaRegistrada(reg(a.id, h.i)))).length
  C.openModal(`<h3>${t.estado === 'abierto' ? 'Terminar Bi-horario' : 'Cierre del turno'}</h3>
    ${t.estado === 'abierto' ? `<div class="hint" style="color:var(--muted);font-size:13px;margin-bottom:10px">Al terminar, el turno queda cerrado. Podrás corregirlo hasta 2 días después.${sinRegistro ? ` <b>Ojo: ${sinRegistro} persona(s) no tienen ninguna hora registrada.</b>` : ''}</div>` : ''}
    ${sinMetaTurno(t.linea) ? '' : `<div class="field"><label>Unidades fabricadas en el turno (sacos completos de cada código)</label>
      <div class="bh-cierre">${T.hojas.map(h => `<div><span><b class="mono">${C.esc(h.codigo)}</b><small>${C.esc(C.m1.codeInfo(h.codigo).cliente || '')}</small></span>
        <input type="number" class="tt-uni" data-id="${h.id}" inputmode="numeric" min="0" step="1" placeholder="0" value="${h.unidades_reportadas ?? ''}"></div>`).join('') || '<div class="muted">Este turno no tiene referencias.</div>'}</div>
      <div class="hint" style="color:var(--muted);font-size:12px;margin-top:6px">Meta del turno: <b>${C.fmt0(t.meta_turno || 0)}</b>. Con esto se califica a patinadores, sopladores y perforación de bafles.</div></div>`}
    <div class="field"><label>Observaciones (personal de amarre, soplado, pie de máquina, novedades…)</label>
      <textarea id="tt-obs" rows="4" style="width:100%;font:inherit;padding:8px;border-radius:8px;border:1px solid var(--line);background:var(--surface);color:var(--fg)">${C.esc(t.observaciones || '')}</textarea></div>
    <div class="modal-actions"><button class="btn ghost" data-act="closeModal">Cancelar</button><button class="btn go" id="tt-ok">${t.estado === 'abierto' ? '✓ Terminar' : 'Guardar'}</button></div>`)
  document.getElementById('tt-ok').addEventListener('click', () => {
    const inputs = [...document.querySelectorAll('.tt-uni')]
    if (inputs.some(i => i.value === '')) { C.toast('Escribe las unidades fabricadas de cada código (0 si no se terminó ninguno).'); return }
    inputs.forEach(i => { const h = T.hojas.find(x => x.id === i.dataset.id); if (h) cambio('bh_hojas', 'upsert', { ...h, unidades_reportadas: Math.max(0, +i.value) }) })
    const set = { observaciones: document.getElementById('tt-obs').value.trim() }
    if (t.estado === 'abierto') { set.estado = 'terminado'; set.terminado_at = new Date().toISOString() }
    cambio('bh_turnos', 'update', { set, match: { id: t.id } })
    C.closeModal(); C.toast(set.estado ? 'Bi-horario terminado.' : 'Cierre guardado.'); pintarTurno()
  })
}

function modalMetaTurno() {
  C.openModal(`<h3>Meta del turno</h3>
    <div class="field"><label>Sacos de la línea en el turno</label><input type="number" id="mt-v" inputmode="numeric" min="1" step="1" value="${T.turno.meta_turno ?? ''}"></div>
    <div class="modal-actions"><button class="btn ghost" data-act="closeModal">Cancelar</button><button class="btn go" id="mt-ok">Guardar</button></div>`)
  const i = document.getElementById('mt-v'); setTimeout(() => i.focus(), 50)
  document.getElementById('mt-ok').addEventListener('click', () => {
    const v = +i.value; if (!v || v <= 0) { C.toast('Escribe la meta del turno.'); return }
    cambio('bh_turnos', 'update', { set: { meta_turno: v }, match: { id: T.turno.id } })
    reescalarMesas()
    C.closeModal(); pintarTurno()
    if (mesasDe().length > 1) C.toast('Las mesas de revisión se ajustaron a la nueva meta en la misma proporción. Revísalas en ✎ Mesas y metas.', 5000)
  })
}

/* ---------- confirmaciones de borrado ---------- */
function confirmar(titulo, texto, alAceptar) {
  C.openModal(`<h3>${titulo}</h3><div class="hint" style="color:var(--muted);font-size:13px">${texto}</div>
    <div class="modal-actions"><button class="btn ghost" data-act="closeModal">Cancelar</button><button class="btn danger" id="cf-ok">Sí, quitar</button></div>`)
  document.getElementById('cf-ok').addEventListener('click', () => { alAceptar(); C.closeModal(); pintarTurno() })
}

/* ---------- clics ---------- */
async function onClick(e) {
  const x = e.target.closest('[data-a]'); if (!x) return
  // Calidad solo consulta pedidos: no abre turnos ni cambia de vista.
  if (esCalidad() && !['verPedido', 'volverPedidos', 'filtroPed'].includes(x.dataset.a)) return
  const id = x.dataset.id
  switch (x.dataset.a) {
    case 'nuevoTurno': return modalNuevoTurno()
    case 'abrir': return abrirTurno(id)
    case 'volver': return pintarLista()
    case 'vistaLista': vistaLista = x.dataset.v; return pintarLista()
    case 'filtroEstado': filtroEstado = x.dataset.v; return pintarLista()
    case 'hoja': hojaActual = id; vistaTurno = 'hojas'; return pintarTurno()
    case 'vistaGeneral': vistaTurno = 'general'; return pintarTurno()
    case 'vistaPersonas': vistaTurno = 'personas'; return pintarTurno()
    case 'verMarcador': return C.verMarcador(x.dataset.c)
    case 'ptPersona': return modalPersonasPT()
    case 'ptProd': return modalProduccionPT(x.dataset.c)
    case 'ptFuera': return modalFueraPT(x.dataset.c)
    case 'ptBorrar': cambio('bh_pt', 'delete', { id }); return pintarTurno()
    case 'ptEditar': { const f = T.pt.find(r => r.id === id); return f && modalProduccionPT(f.cedula, f) }
    case 'ptQuitar': {
      const c = x.dataset.c
      return confirmar('Quitar persona', `¿Quitar a <b>${C.esc(opNombre(c))}</b> de este turno? Se borra también lo que tenía anotado.`, () => {
        T.pt.filter(r => r.cedula === c).forEach(r => cambio('bh_pt', 'delete', { id: r.id }))
        const p = T.ptp.find(r => r.cedula === c); if (p) cambio('bh_pt_personas', 'delete', { id: p.id })
        pintarTurno()
      })
    }
    case 'proyeccion': verProyeccion = !verProyeccion; return pintarTurno()
    case 'toggleMapa': hojasMapa.has(hojaActual) ? hojasMapa.delete(hojaActual) : hojasMapa.add(hojaActual); guardarMapa(); return pintarTurno()
    case 'verBloque': {
      // Desde el mapa: abre el detalle de la hoja con esa operación expandida y la muestra.
      if (vistaTurno === 'general') return
      hojasMapa.delete(hojaActual); guardarMapa(); colapsados.delete(id); guardarColapsados(); pintarTurno()
      const toggle = el.querySelector(`[data-a="toggleBloque"][data-id="${id}"]`)
      if (toggle) toggle.closest('.bh-bloque').scrollIntoView({ behavior: 'smooth', block: 'start' })
      return
    }
    case 'metaTurno': return modalMetaTurno()
    case 'editarTurno': return modalEditarTurno()
    case 'editarHoja': return modalReferencia(id)
    case 'editarAsig': return modalEditarPersona(id)
    case 'factor': {
      const a = T.asig.find(y => y.id === id); if (!a) return
      const f = await preguntarFactor(a.cedula, T.bloques.find(b => b.id === a.bloque_id), +a.factor)
      cambio('bh_asignaciones', 'upsert', { ...a, factor: f }); C.closeModal(); return pintarTurno()
    }
    case 'eliminarTurno': {
      const t = T.turno
      C.openModal(`<h3>Eliminar turno</h3><div class="hint" style="color:var(--muted);font-size:13px">¿Eliminar el turno <b>${C.esc(lineaTxt(t.linea))} · ${C.esc(turnoTxt(t.turno))}</b> del ${fechaTxt(t.fecha)} con todas sus referencias, operaciones y registros? <b>No se puede deshacer.</b></div>
        <div class="modal-actions"><button class="btn ghost" data-act="closeModal">Cancelar</button><button class="btn danger" id="el-ok">Sí, eliminar</button></div>`)
      document.getElementById('el-ok').addEventListener('click', async () => {
        encolar('bh_turnos', 'delete', { id: t.id })
        // Espera a que la cola termine de enviar (máx. 8 s) para que la lista ya no lo muestre.
        for (let i = 0; i < 40 && cola.length; i++) { await enviar(); await new Promise(r => setTimeout(r, 200)) }
        try { localStorage.removeItem('bh_turno_' + t.id) } catch (e) {}
        C.closeModal(); C.toast('Turno eliminado.'); pintarLista()
      })
      return
    }
    case 'toggleBloque': colapsados.has(id) ? colapsados.delete(id) : colapsados.add(id); guardarColapsados(); return pintarTurno()
    case 'toggleTodos': {
      const ids = T.bloques.filter(b => b.hoja_id === hojaActual).map(b => b.id)
      const todos = ids.every(i => colapsados.has(i))
      ids.forEach(i => todos ? colapsados.delete(i) : colapsados.add(i))
      guardarColapsados(); return pintarTurno()
    }
    case 'referencia': return modalReferencia()
    case 'operacion': return modalOperacion()
    case 'editarBloque': return esMesa(T.bloques.find(y => y.id === id) || {}) ? modalMesas() : modalOperacion(id)
    case 'mesas': return modalMesas()
    case 'personas': return modalPersonas(id)
    case 'pieMaquina': { const h = T.hojas.find(y => y.id === hojaActual); return h && agregarPie(h) }
    case 'mgPersona': return modalManguita()
    case 'mgOperacion': return modalManguita(x.dataset.c)
    case 'mgEditar': return modalManguita(null, T.bloques.find(y => y.id === id))
    case 'mgLider': return agregarLider()
    case 'vistaManguita': vistaTurno = 'hojas'; return pintarTurno()
    case 'verPedido': pedidoBuscado = x.dataset.p; window.scrollTo(0, 0); return pintarLista()
    case 'volverPedidos': pedidoBuscado = ''; return pintarLista()
    case 'filtroPed': filtroPed = x.dataset.v; return pintarLista()
    case 'mgQuitarPersona': {
      // Quita a la persona de manguita en esta referencia: todas sus operaciones y horas.
      const c = x.dataset.c
      const suyos = T.bloques.filter(b => b.hoja_id === hojaActual && b.area === MANGUITA && b.operacion !== LIDER && T.asig.some(a => a.bloque_id === b.id && a.cedula === c))
      return confirmar('Quitar persona', `¿Quitar a <b>${C.esc(opNombre(c))}</b> de manguita? Se borran sus ${suyos.length} operación(es) y las horas registradas.`, () => suyos.forEach(b => cambio('bh_bloques', 'delete', { id: b.id })))
    }
    case 'celda': return modalCelda(id, +x.dataset.h)
    case 'terminar': return modalTerminar()
    case 'quitarAsig': {
      const a = T.asig.find(y => y.id === id)
      return confirmar('Quitar persona', `¿Quitar a <b>${C.esc(opNombre(a.cedula))}</b> de esta operación? Se borran sus horas registradas en ella.`, () => cambio('bh_asignaciones', 'delete', { id }))
    }
    case 'quitarBloque': {
      const b = T.bloques.find(y => y.id === id)
      const de = b.area === MANGUITA && b.operacion !== LIDER ? ` de ${C.esc(opNombre((T.asig.find(a => a.bloque_id === b.id) || {}).cedula))}` : ''
      return confirmar('Quitar operación', `¿Quitar <b>${C.esc(b.operacion)}</b>${de} con sus horas registradas?`, () => cambio('bh_bloques', 'delete', { id }))
    }
    case 'quitarHoja': {
      const h = T.hojas.find(y => y.id === hojaActual)
      // La revisión es del turno: si sus mesas están guardadas en esta hoja, pasan a otra antes de quitarla.
      const otra = T.hojas.find(y => y.id !== h.id)
      const mesas = mesasDe().filter(b => b.hoja_id === h.id)
      const aviso = mesas.length ? (otra ? ' La revisión del turno se conserva.' : ' Como es la única referencia, también se quita la revisión del turno.') : ''
      return confirmar('Quitar referencia', `¿Quitar <b>${C.esc(h.codigo)}</b> de este turno con todas sus operaciones y registros?${aviso}`, () => {
        if (otra) mesas.forEach(b => cambio('bh_bloques', 'upsert', { ...b, hoja_id: otra.id }))
        cambio('bh_hojas', 'delete', { id: h.id })
      })
    }
  }
}
