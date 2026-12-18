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

## Servidor de recetas (worker/)

Busca recetas en internet con tus ingredientes. Claude (`claude-opus-5-5` con búsqueda web) encuentra recetas en webs de cocina, las adapta a los ingredientes que tienes y devuelve el enlace de cada una. El servidor descarta las recetas cuyo enlace no aparece en los resultados de la búsqueda. Las calorías y el precio los calcula la app con sus propios datos.

Si el modelo rechaza una petición, la API la reintenta con otro modelo (`fallbacks: "default"`).

### Puesta en marcha (una vez)

1. Crea una cuenta gratuita en Cloudflare. En *Workers & Pages* copia tu **Account ID**.
2. En *My Profile > API Tokens*, crea un token con la plantilla **Edit Cloudflare Workers**.
3. En console.anthropic.com crea una **clave de API** y pon un límite de gasto mensual (*Limits*).
4. Inventa un **código de acceso** largo. Solo lo usarán tu app y tú.
5. En este repositorio, en *Settings > Secrets and variables > Actions*, añade estos cuatro secretos:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
   - `ANTHROPIC_API_KEY`
   - `CODIGO_ACCESO`
6. En *Actions*, abre **Desplegar servidor de recetas** y pulsa *Run workflow*. Al acabar, el log muestra la dirección: `https://dieta-recetas.<tu-subdominio>.workers.dev`.
7. En la app, ve a *Ajustes > Búsqueda de recetas en internet*. Pega la dirección y el código y pulsa *Probar conexión*.

### Coste orientativo

Es una estimación, no una medida. Una búsqueda de 3 recetas usa unas 3–5 búsquedas web y unos 30.000–60.000 tokens de entrada. Eso son unos 0,20–0,40 $ por búsqueda. La app muestra el uso real de cada búsqueda.

El plan gratuito de Cloudflare cubre de sobra el uso personal.
