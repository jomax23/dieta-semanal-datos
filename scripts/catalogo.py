#!/usr/bin/env python3
"""
Descarga el catálogo de alimentación de Mercadona (precios del almacén de tu código postal)
y de Consum online (referencia para Charter) para el buscador de "Añadir producto".

Uso:
    python3 scripts/catalogo.py 12006 [carpeta_salida] [--nutricion cache.json] [--max-off N]

Con --nutricion añade a cada producto su Nutri-Score, grupo NOVA, kcal, proteína, hidratos y grasa por 100 g
de Open Food Facts (por código de barras). La caché guarda lo ya consultado; solo se piden
los productos nuevos (y los no encontrados, cada 30 días), como mucho N por ejecución.

Escribe:
    <salida>/catalogo-meta.json      -> documentos para la base de datos de la app
    <salida>/catalogo-M-0.json ...   (trozos de menos de 230 KB)

Formato de cada producto: [id, nombre, tamaño, unidad, precio, precio_antes, categoría, aprox, oferta_hasta,
                           nutriscore (0=A..4=E, -1 sin dato), nova (1-4, 0 sin dato), kcal, proteína, hidratos, grasa]
(los valores nutricionales son por 100 g/ml; -1 = sin dato)
"""
import datetime, json, pathlib, sys, threading, time, urllib.error, urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
UA = {'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json', 'Content-Type': 'application/json'}
OFF_UA = {'User-Agent': 'DietaSemanal/1.0', 'Accept': 'application/json'}
EANS = {}  # id -> código de barras (Consum lo da en el listado)
M_SKIP = {'Bebé', 'Cuidado del cabello', 'Cuidado facial y corporal', 'Fitoterapia y parafarmacia', 'Limpieza y hogar', 'Maquillaje', 'Mascotas'}
C_CATS = {2811: 'Despensa', 1690: 'Bebidas', 2812: 'Frescos', 4108: 'Horno', 1833: 'Platos preparados', 1783: 'Congelados'}


def req(url, method='GET', body=None, headers=UA):
    for i in range(4):
        try:
            r = urllib.request.Request(url, method=method, headers=headers, data=json.dumps(body).encode() if body else None)
            with urllib.request.urlopen(r, timeout=30) as f:
                return f.headers, json.load(f)
        except urllib.error.HTTPError as e:
            if i == 3 or (400 <= e.code < 500 and e.code != 429):
                raise
            time.sleep(2 * (i + 1))
        except Exception:
            if i == 3:
                raise
            time.sleep(2 * (i + 1))


def num(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return 0.0


def mercadona(cp, cats):
    h, _ = req('https://tienda.mercadona.es/api/postal-codes/actions/change-pc/', 'PUT', {'new_postal_code': cp})
    wh = h.get('x-customer-wh')
    _, tree = req(f'https://tienda.mercadona.es/api/categories/?lang=es&wh={wh}')
    out, seen = [], set()
    for top in tree['results']:
        if top['name'] in M_SKIP:
            continue
        for sub in top['categories']:
            _, d = req(f"https://tienda.mercadona.es/api/categories/{sub['id']}/?lang=es&wh={wh}")
            ci = cats.setdefault(top['name'], len(cats))
            for group in d.get('categories', []):
                for p in group.get('products', []):
                    if p['id'] in seen or not p.get('published', True):
                        continue
                    seen.add(p['id'])
                    pi = p['price_instructions']
                    price = num(pi.get('unit_price'))
                    fmt = (pi.get('size_format') or '').lower()
                    us = num(pi.get('unit_size'))
                    if fmt in ('kg', 'l') and us:
                        size, unit = round(us * 1000), 'g' if fmt == 'kg' else 'ml'
                    elif fmt in ('g', 'ml') and us:
                        size, unit = round(us), fmt
                    else:
                        size, unit = max(1, round(us) if us else int(pi.get('total_units') or 1)), 'ud'
                    was = num(pi.get('previous_unit_price')) if pi.get('price_decreased') else 0
                    name = p['display_name'] + (f" ({p['packaging']})" if p.get('packaging') else '')
                    out.append(['M' + p['id'], name, size, unit, price, round(was, 2), ci, 1 if pi.get('approx_size') else 0, ''])
            time.sleep(0.1)
    return wh, out


def consum(cats):
    out, seen = [], set()
    for cid, cname in C_CATS.items():
        ci = cats.setdefault(cname, len(cats))
        off = 0
        while True:
            _, d = req(f'https://tienda.consum.es/api/rest/V1.0/catalog/product?limit=100&offset={off}&categories={cid}')
            for p in d.get('products', []):
                code = p.get('code')
                if not code or code in seen:
                    continue
                seen.add(code)
                if p.get('ean'):
                    EANS['C' + code] = str(p['ean'])
                pd, pr = p.get('productData', {}), p.get('priceData', {})
                prices = {x['id']: x for x in pr.get('prices', [])}
                base = prices.get('PRICE')
                if not base:
                    continue
                price, per = num(base['value'].get('centAmount')), num(base['value'].get('centUnitAmount'))
                ut = (pr.get('unitPriceUnitType') or '').lower()
                if per and ('kg' in ut or ut.endswith(' l')):
                    size, unit = round(price / per * 1000), 'g' if 'kg' in ut else 'ml'
                else:
                    size, unit = 1, 'ud'
                was, until = 0, ''
                o = prices.get('OFFER_PRICE')
                if o and num(o['value'].get('centAmount')) < price:
                    was, price, until = price, num(o['value']['centAmount']), (o.get('toDate') or '')[:10]
                brand = (pd.get('brand') or {}).get('name') or ''
                name = pd.get('name', '') + (f' · {brand}' if brand and brand.lower() not in pd.get('name', '').lower() else '')
                approx = 1 if 'aprox' in (pd.get('format') or '').lower() else 0
                out.append(['C' + code, name, max(1, size), unit, price, was, ci, approx, until])
            if not d.get('hasMore'):
                break
            off += 100
            time.sleep(0.1)
    return out


NS = {'a': 0, 'b': 1, 'c': 2, 'd': 3, 'e': 4}


def off_row(p):
    n = p.get('nutriments') or {}
    ns = NS.get((p.get('nutriscore_grade') or '').lower(), -1)
    nova = int(p.get('nova_group') or 0)
    def val(k, nd=1):
        v = n.get(k)
        return round(float(v), nd) if isinstance(v, (int, float)) else -1

    return [ns, nova, val('energy-kcal_100g', 0), val('proteins_100g'), val('carbohydrates_100g'), val('fat_100g')]


def off_brand(brand, pages=200):
    out = {}
    for page in range(1, pages + 1):
        try:
            _, d = req(f'https://world.openfoodfacts.org/api/v2/search?brands_tags={brand}&fields=code,nutriscore_grade,nova_group,nutriments&page_size=100&page={page}', headers=OFF_UA)
        except Exception as e:
            print(f'  OFF {brand} página {page}: {e}', flush=True)
            break
        for p in d.get('products', []):
            if p.get('code'):
                out[p['code']] = off_row(p)
        if page >= (d.get('page_count') or 0) or not d.get('products'):
            break
        time.sleep(6.5)  # límite de Open Food Facts: 10 búsquedas por minuto
    return out


def load_cache(path):
    if path.is_dir():
        cache = {}
        for f in sorted(path.glob('nutricion-*.json')):
            cache.update(json.loads(f.read_text()).get('items', {}))
        return cache
    return json.loads(path.read_text()).get('items', {}) if path.exists() else {}


def save_cache(path, cache):
    if not path.is_dir():
        path.write_text(json.dumps({'items': cache}, separators=(',', ':')))


def enrich(items, cache_path, max_off):
    today = datetime.date.today()
    path = pathlib.Path(cache_path)
    cache = load_cache(path)
    todo = []
    for it in items:
        c = cache.get(it[0])
        if not c:
            todo.append(it[0])
        elif c[0] == -1 and c[1] == 0 and (today - datetime.date.fromisoformat(c[7])).days >= 30:
            todo.append(it[0])
    todo = todo[:max_off]
    print(f'Nutrición: {len(cache)} en caché, {len(todo)} por consultar', flush=True)
    if todo:
        # códigos de barras de Mercadona (ficha de producto), guardados en la caché para no repetir
        for pid, c in cache.items():
            if len(c) > 6 and c[6] and pid not in EANS:
                EANS[pid] = c[6]
        eans_file = (path if path.is_dir() else path.parent) / 'eans.json'
        if eans_file.exists():
            for k, v in json.loads(eans_file.read_text()).items():
                EANS.setdefault(k, v)
        miss = [pid for pid in todo if pid.startswith('M') and pid not in EANS]

        def ficha(pid):
            try:
                _, d = req(f'https://tienda.mercadona.es/api/products/{pid[1:]}/?lang=es')
                return pid, str(d['ean']) if d.get('ean') else ''
            except Exception:
                return pid, None

        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(6) as ex:
            for n, (pid, ean) in enumerate(ex.map(ficha, miss), 1):
                if ean:
                    EANS[pid] = ean
                if n % 300 == 0 or n == len(miss):
                    print(f'  códigos de barras Mercadona {n}/{len(miss)}', flush=True)
                    eans_file.write_text(json.dumps({k: v for k, v in EANS.items() if k.startswith('M')}))
        need = {EANS[p] for p in todo if p in EANS}
        bulk = {}
        bulk_file = eans_file.parent / 'off-marcas.json'
        if len(need) > 300:  # primera carga: descarga por marca, mucho más rápida
            if bulk_file.exists():
                bulk = json.loads(bulk_file.read_text())
            else:
                for brand in ('hacendado', 'consum'):
                    bulk.update(off_brand(brand))
                    print(f'  OFF marca {brand}: {len(bulk)} productos', flush=True)
                bulk_file.write_text(json.dumps(bulk))
        lock = threading.Lock()
        last = [0.0]

        def lookup(pid):
            ean = EANS.get(pid)
            row = bulk.get(ean) if ean else None
            if ean and row is None:
                with lock:  # como mucho ~90 consultas por minuto (límite de Open Food Facts: 100)
                    wait = last[0] + 0.67 - time.time()
                    if wait > 0:
                        time.sleep(wait)
                    last[0] = time.time()
                try:
                    _, d = req(f'https://world.openfoodfacts.org/api/v2/product/{ean}?fields=code,nutriscore_grade,nova_group,nutriments', headers=OFF_UA)
                    row = off_row(d['product']) if d.get('status') == 1 and d.get('product') else None
                except Exception:
                    row = None
            return pid, ean, row

        from concurrent.futures import ThreadPoolExecutor as TPE
        with TPE(4) as ex:
            for done, (pid, ean, row) in enumerate(ex.map(lookup, todo), 1):
                cache[pid] = (row or [-1, 0, -1, -1, -1, -1]) + [ean or '', today.isoformat()]
                if done % 250 == 0:
                    print(f'  {done}/{len(todo)}', flush=True)
                    save_cache(path, cache)
        save_cache(path, cache)
    found = 0
    for it in items:
        c = cache.get(it[0], [-1, 0, -1, -1, -1, -1])
        it.extend(c[:6])
        found += c[0] >= 0 or c[1] > 0
    print(f'Nutrición: {found} de {len(items)} productos con datos', flush=True)
    return cache


def chunks(items, limit=230_000):
    cur, size = [], 2
    for it in items:
        s = len(json.dumps(it, ensure_ascii=False, separators=(',', ':'))) + 1
        if cur and size + s > limit:
            yield cur
            cur, size = [], 2
        cur.append(it)
        size += s
    if cur:
        yield cur


def main():
    args = sys.argv[1:]
    nut = max_off = None
    if '--nutricion' in args:
        i = args.index('--nutricion')
        nut = args[i + 1]
        del args[i : i + 2]
    if '--max-off' in args:
        i = args.index('--max-off')
        max_off = int(args[i + 1])
        del args[i : i + 2]
    cp = args[0] if args else '12006'
    outdir = pathlib.Path(args[1] if len(args) > 1 else ROOT / 'catalogo')
    outdir.mkdir(parents=True, exist_ok=True)
    cats = {}
    wh, m = mercadona(cp, cats)
    c = consum(cats)
    if len(m) < 1000 or len(c) < 1000:
        sys.exit(f'Catálogo incompleto (Mercadona {len(m)}, Consum {len(c)}): no se escribe nada')
    cache = enrich(m + c, nut, max_off if max_off is not None else 400) if nut else None
    meta = {'fetchedAt': datetime.date.today().isoformat(), 'generatedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'), 'postalCode': cp, 'mercadonaWarehouse': wh,
            'cats': [k for k, _ in sorted(cats.items(), key=lambda kv: kv[1])], 'chunks': {}}
    for store, items in (('M', m), ('C', c)):
        parts = list(chunks(items))
        meta['chunks'][store] = len(parts)
        for i, part in enumerate(parts):
            (outdir / f'catalogo-{store}-{i}.json').write_text(json.dumps({'items': part}, ensure_ascii=False, separators=(',', ':')))
    if cache is not None:
        # caché de nutrición en trozos, para guardarla en la base de datos (nutricion/<i>)
        for f in outdir.glob('nutricion-*.json'):
            f.unlink()
        parts = list(chunks(list(cache.items())))
        meta['chunks']['N'] = len(parts)
        for i, part in enumerate(parts):
            (outdir / f'nutricion-{i}.json').write_text(json.dumps({'items': dict(part)}, separators=(',', ':')))
    (outdir / 'catalogo-meta.json').write_text(json.dumps(meta, ensure_ascii=False))
    print(f'Mercadona {len(m)} · Consum {len(c)} productos · {meta["chunks"]} trozos en {outdir}')


main()
