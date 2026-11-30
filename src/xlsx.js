// La librería de Excel pesa ~900 KB y solo se usa al cargar o descargar archivos.
// Antes se descargaba al abrir la app (y frenaba el arranque en las tablets); ahora se pide al usarla.
const URL_XLSX = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'
let promesa = null
export function cargarXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX)
  if (!promesa) promesa = new Promise((ok, mal) => {
    const s = document.createElement('script')
    s.src = URL_XLSX
    s.onload = () => ok(window.XLSX)
    s.onerror = () => { promesa = null; s.remove(); mal(new Error('No se pudo descargar el lector de Excel. Revisa la conexión.')) }
    document.head.appendChild(s)
  })
  return promesa
}
