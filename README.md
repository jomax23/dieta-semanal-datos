# dieta-semanal-datos

Precios y catálogo de productos para la app **Dieta semanal**.

- `scripts/catalogo.py` descarga el catálogo de alimentación de Mercadona (precios del almacén del código postal) y de Consum online (referencia para Charter), y añade Nutri-Score, NOVA, kcal, proteína, hidratos y grasa de Open Food Facts por código de barras.
- `.github/workflows/precios.yml` lo ejecuta cada noche (4:47 UTC) y guarda el resultado en la rama **`datos`**, siempre con un único commit para que el repositorio no crezca.
- `config.json`: código postal y cuántos productos nuevos consultar en Open Food Facts por noche.

Para lanzarlo a mano: pestaña **Actions** → «Actualizar precios» → **Run workflow**.

## Archivos de la rama `datos`

| Archivo | Contenido |
|---|---|
| `catalogo-meta.json` | fecha, código postal, almacén de Mercadona, categorías y número de trozos |
| `catalogo-M-<i>.json`, `catalogo-C-<i>.json` | productos de Mercadona y Consum |
| `nutricion-<i>.json` | caché de Open Food Facts (por producto) |
| `eans.json` | códigos de barras de Mercadona ya consultados |

Cada producto es `[id, nombre, tamaño, unidad, precio, precio_antes, categoría, aprox, oferta_hasta, nutriscore, nova, kcal, proteína, hidratos, grasa]`. Los valores nutricionales son por 100 g/ml; `-1` es sin dato.

Los precios son los de las tiendas online. En tienda física pueden variar.
