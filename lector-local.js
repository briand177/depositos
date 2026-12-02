// Lectura rápida de comprobantes EN EL TELÉFONO (sin Gemini).
//
// - PDF: casi todos los bancos mandan el PDF con el texto adentro. Se saca con pdf.js,
//   sin OCR (exacto e instantáneo). Si el PDF es una foto escaneada, se le hace OCR.
// - Fotos y capturas: OCR con Tesseract.js, que corre en el navegador. Primero sobre la
//   imagen en grises con más contraste; si faltan datos, una segunda pasada en blanco y
//   negro "adaptativo" (sirve para fotos con sombras o tickets térmicos gastados).
// - Después unas reglas sacan fecha, importe, DNI/CUIT, nro y destino, con el mismo
//   formato que devuelve Gemini, y el script arma la línea igual que siempre.
//
// La primera vez baja ~5 MB (el OCR y el idioma español); después queda guardado.
// Uso: LectorLocal.leer(archivo) -> Promise<{ util, extraido, texto, fuente, ms } | null>

(function () {
  var TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  var PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js';
  var PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';

  // Datos de Movil Carga (los mismos que EMPRESA en App.js).
  var EMPRESA = {
    cuit: '30708839155',
    cbu: '0720042720000001553972',
    cuenta: '100577417'
  };
  // Datos de Recargamania SRL (RV, Banco Macro): los mismos que EMPRESA_RV en RV.js.
  var EMPRESA_RV = {
    nombre: /RECARGA\s*-?\s*MAN[I1L]A/,
    cuit: '30716900904',
    cbu: '2850302630094203589511'
  };

  // ---------- Carga de librerías ----------
  var scripts = {};
  function cargarScript(url) {
    if (!scripts[url]) {
      scripts[url] = new Promise(function (ok, mal) {
        var s = document.createElement('script');
        s.src = url;
        s.async = true;
        s.onload = ok;
        s.onerror = function () { delete scripts[url]; mal(new Error('No se pudo bajar ' + url)); };
        document.head.appendChild(s);
      });
    }
    return scripts[url];
  }

  // Un solo "worker" de OCR. Se apaga solo después de 2 minutos sin uso (libera memoria).
  var worker = null, apagado = null, enUso = 0;
  function tomarWorker() {
    enUso++;
    clearTimeout(apagado);
    if (!worker) {
      worker = cargarScript(TESSERACT).then(function () {
        return window.Tesseract.createWorker('spa', 1);
      }).then(function (w) {
        return w.setParameters({ preserve_interword_spaces: '1' }).then(function () { return w; });
      });
      worker.catch(function () { worker = null; });
    }
    return worker;
  }
  function soltarWorker() {
    enUso = Math.max(0, enUso - 1);
    if (enUso) return;
    clearTimeout(apagado);
    apagado = setTimeout(function () {
      var w = worker;
      worker = null;
      if (w) w.then(function (x) { x.terminate(); }, function () {});
    }, 120000);
  }

  function ocr(canvas, psm) {
    return tomarWorker().then(function (w) {
      return w.setParameters({ tessedit_pageseg_mode: String(psm || 3) })
        .then(function () { return w.recognize(canvas); });
    }).then(function (res) {
      soltarWorker();
      var d = res.data || {};
      var lineas = (d.lines || []).map(function (l) {
        return { t: String(l.text || '').trim(), c: l.confidence };
      }).filter(function (l) { return l.t; });
      if (!lineas.length) {
        lineas = String(d.text || '').split('\n').map(function (t) {
          return { t: t.trim(), c: d.confidence || 0 };
        }).filter(function (l) { return l.t; });
      }
      return lineas;
    }, function (e) { soltarWorker(); throw e; });
  }

  // ---------- Preparación de la imagen ----------
  function lienzo(w, h) {
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  // Escala pensada para el OCR: las capturas quedan casi igual, las fotos grandes se achican
  // y las imágenes chiquitas se agrandan (Tesseract lee mejor con letras de ~30 px).
  function escalaOcr(w, h) {
    var mayor = Math.max(w, h);
    if (mayor > 2400) return 2400 / mayor;
    if (mayor < 1300) return Math.min(2.5, 1700 / mayor);
    return 1;
  }

  // Grises + contraste estirado. Si el fondo es oscuro (modo noche), se invierte.
  function aGrises(fuente, w, h) {
    var c = lienzo(w, h);
    var ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(fuente, 0, 0, w, h);
    var img = ctx.getImageData(0, 0, w, h);
    var px = img.data, n = w * h, gris = new Uint8ClampedArray(n), hist = new Uint32Array(256), suma = 0;
    for (var i = 0; i < n; i++) {
      var g = (px[i * 4] * 299 + px[i * 4 + 1] * 587 + px[i * 4 + 2] * 114) / 1000;
      gris[i] = g;
      hist[gris[i]]++;
      suma += g;
    }
    var invertir = suma / n < 110;
    // Percentiles 1 % y 99 % para estirar el contraste.
    var bajo = 0, alto = 255, acum = 0;
    for (var v = 0; v < 256; v++) { acum += hist[v]; if (acum > n * 0.01) { bajo = v; break; } }
    acum = 0;
    for (v = 255; v >= 0; v--) { acum += hist[v]; if (acum > n * 0.01) { alto = v; break; } }
    var rango = Math.max(1, alto - bajo);
    for (i = 0; i < n; i++) {
      var x = (gris[i] - bajo) * 255 / rango;
      if (invertir) x = 255 - x;
      gris[i] = x;
      px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = gris[i];
      px[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return { canvas: c, gris: gris, w: w, h: h };
  }

  // Blanco y negro adaptativo (Bradley): cada punto se compara con el promedio de su zona,
  // así las sombras y el papel gastado no se comen las letras.
  function binarizar(g) {
    var w = g.w, h = g.h, gris = g.gris;
    var integral = new Float64Array((w + 1) * (h + 1));
    for (var y = 1; y <= h; y++) {
      var fila = 0;
      for (var x = 1; x <= w; x++) {
        fila += gris[(y - 1) * w + (x - 1)];
        integral[y * (w + 1) + x] = integral[(y - 1) * (w + 1) + x] + fila;
      }
    }
    var r = Math.max(8, Math.round(Math.max(w, h) / 40));
    var c = lienzo(w, h);
    var ctx = c.getContext('2d');
    var img = ctx.createImageData(w, h);
    var px = img.data;
    for (y = 0; y < h; y++) {
      var y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
      for (x = 0; x < w; x++) {
        var x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
        var area = (x1 - x0 + 1) * (y1 - y0 + 1);
        var s = integral[(y1 + 1) * (w + 1) + (x1 + 1)] - integral[y0 * (w + 1) + (x1 + 1)] -
          integral[(y1 + 1) * (w + 1) + x0] + integral[y0 * (w + 1) + x0];
        var val = gris[y * w + x] * area < s * 0.85 ? 0 : 255;
        var k = (y * w + x) * 4;
        px[k] = px[k + 1] = px[k + 2] = val;
        px[k + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  function leerImagen(fuente, w, h) {
    var esc = escalaOcr(w, h);
    var g = aGrises(fuente, Math.round(w * esc), Math.round(h * esc));
    return ocr(g.canvas, 3).then(function (lineas1) {
      var ex1 = interpretar(lineas1);
      if (completo(ex1)) return { lineas: lineas1, fuente: 'ocr' };
      // Segunda pasada: blanco y negro adaptativo y texto "suelto" (columnas, tickets).
      return ocr(binarizar(g), 11).then(function (lineas2) {
        return { lineas: lineas1.concat([{ t: '', c: 0 }], lineas2), fuente: 'ocr x2' };
      }, function () { return { lineas: lineas1, fuente: 'ocr' }; });
    });
  }

  function completo(ex) {
    var faltaDoc = !ex.documento_origen && ex.tipo !== 'deposito_efectivo';
    var faltaNro = !ex.nro_operacion && ex.tipo === 'deposito_efectivo';
    return Boolean(ex.fecha && ex.importe && !faltaDoc && !faltaNro);
  }

  // ---------- PDF ----------
  function pdfjs() {
    return cargarScript(PDFJS).then(function () {
      var lib = window.pdfjsLib;
      lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
      return lib;
    });
  }

  // Arma renglones con los pedazos de texto del PDF (los que están a la misma altura).
  function renglonesPdf(items) {
    var filas = [];
    items.forEach(function (it) {
      if (!it.str || !it.str.trim()) return;
      var y = it.transform[5], x = it.transform[4];
      var fila = null;
      for (var i = 0; i < filas.length; i++) {
        if (Math.abs(filas[i].y - y) < Math.max(2, (it.height || 8) * 0.45)) { fila = filas[i]; break; }
      }
      if (!fila) { fila = { y: y, items: [] }; filas.push(fila); }
      fila.items.push({ x: x, w: it.width || 0, s: it.str });
    });
    filas.sort(function (a, b) { return b.y - a.y; });
    return filas.map(function (f) {
      f.items.sort(function (a, b) { return a.x - b.x; });
      var texto = '', fin = null;
      f.items.forEach(function (it) {
        if (fin !== null && it.x - fin > 1.5) texto += ' ';
        texto += it.s;
        fin = it.x + it.w;
      });
      return { t: texto.replace(/\s+/g, ' ').trim(), c: 100 };
    }).filter(function (l) { return l.t; });
  }

  function leerPdf(archivo) {
    return Promise.all([pdfjs(), archivo.arrayBuffer()]).then(function (r) {
      return r[0].getDocument({ data: new Uint8Array(r[1]) }).promise;
    }).then(function (doc) {
      var paginas = [];
      for (var p = 1; p <= Math.min(2, doc.numPages); p++) paginas.push(p);
      return Promise.all(paginas.map(function (p) {
        return doc.getPage(p).then(function (pag) { return pag.getTextContent(); });
      })).then(function (contenidos) {
        var lineas = [];
        contenidos.forEach(function (c) { lineas = lineas.concat(renglonesPdf(c.items)); });
        var letras = lineas.map(function (l) { return l.t; }).join('').replace(/\s/g, '').length;
        if (letras >= 30) return { lineas: lineas, fuente: 'pdf' };
        // PDF escaneado (es una foto adentro): se dibuja la página y se le hace OCR.
        return doc.getPage(1).then(function (pag) {
          var base = pag.getViewport({ scale: 1 });
          var vp = pag.getViewport({ scale: 1800 / Math.max(base.width, base.height) });
          var c = lienzo(Math.round(vp.width), Math.round(vp.height));
          return pag.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise.then(function () {
            return leerImagen(c, c.width, c.height);
          }).then(function (r) { r.fuente = 'pdf escaneado + ' + r.fuente; return r; });
        });
      });
    });
  }

  // ---------- Reglas para sacar los datos ----------
  function sinAcentos(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  }

  // Arregla letras que el OCR confunde con números, SOLO dentro de números
  // ("3O-7O88391S-5" -> "30-70883915-5"). Palabras normales no se tocan.
  function arreglarNumeros(t) {
    return t.replace(/[0-9OoIl|][0-9OoIl|SB.,\-\/]*[0-9OoIl|]/g, function (tok) {
      var digitos = (tok.match(/[0-9]/g) || []).length;
      var letras = (tok.match(/[OoIl|SB]/g) || []).length;
      if (digitos < 3 || letras > digitos) return tok;
      return tok.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/S/g, '5').replace(/B/g, '8');
    });
  }

  function cuitValido(d) {
    if (!/^(20|23|24|25|26|27|30|33|34)\d{9}$/.test(d)) return false;
    var pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2], suma = 0;
    for (var i = 0; i < 10; i++) suma += parseInt(d[i], 10) * pesos[i];
    var dv = 11 - (suma % 11);
    if (dv === 11) dv = 0;
    return dv !== 10 && dv === parseInt(d[10], 10);
  }

  // Distancia entre dos tiras de dígitos del mismo largo (para el CBU con algún dígito mal leído).
  function parecidas(tira, buscado, tolerancia) {
    for (var i = 0; i + buscado.length <= tira.length; i++) {
      var dif = 0;
      for (var j = 0; j < buscado.length && dif <= tolerancia; j++) if (tira[i + j] !== buscado[j]) dif++;
      if (dif <= tolerancia) return true;
    }
    return false;
  }

  var MESES = { ENE: 1, FEB: 2, MAR: 3, ABR: 4, MAY: 5, JUN: 6, JUL: 7, AGO: 8, SEP: 9, SET: 9, OCT: 10, NOV: 11, DIC: 12 };

  function buscarFecha(t) {
    var m = t.match(/(?:^|[^0-9])(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{4}|\d{2})(?![0-9])/);
    var dia, mes, anio;
    if (m) {
      dia = +m[1]; mes = +m[2]; anio = +m[3];
    } else {
      m = t.match(/(?:^|[^0-9])(\d{1,2})\s*(?:[\/\-.]|\s)\s*(?:DE\s+)?(ENE|FEB|MAR|ABR|MAY|JUN|JUL|AGO|SEP|SET|OCT|NOV|DIC)[A-Z]*\.?\s*(?:[\/\-.]|\s)\s*(?:DE(?:L)?\s+)?(\d{4})(?![0-9])/);
      if (!m) return null;
      dia = +m[1]; mes = MESES[m[2]]; anio = +m[3];
    }
    if (anio < 100) anio += 2000;
    if (dia < 1 || dia > 31 || mes < 1 || mes > 12 || anio < 2020 || anio > 2099) return null;
    return ('0' + dia).slice(-2) + '/' + ('0' + mes).slice(-2) + '/' + anio;
  }

  // "$ 25.000,00" / "$25.000" / "242.500,50" -> número. Entiende 1.234,56 y 1,234.56.
  // (el OCR a veces lee el "$" como "S" o "5": "5 224.500,00")
  var RE_MONTO = /(\$|\bARS|\bS(?=\s?\d)|\b5(?=\s+\d{1,3}[.,]\d{3}))\s*(\d{1,3}(?:[.,]\s?\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?![0-9])/;
  var RE_NUMERO = /(?:^|[^0-9.,])(\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+[.,]\d{2})(?![0-9])/;

  function aNumero(s) {
    s = s.replace(/\s/g, '');
    var ultimoPunto = s.lastIndexOf('.'), ultimaComa = s.lastIndexOf(',');
    var sep = Math.max(ultimoPunto, ultimaComa);
    var decimales = '';
    if (sep !== -1 && s.length - sep - 1 <= 2 && s.length - sep - 1 > 0) {
      decimales = s.slice(sep + 1);
      s = s.slice(0, sep);
    }
    var entero = parseInt(s.replace(/[.,]/g, ''), 10);
    if (isNaN(entero)) return null;
    return entero + (decimales ? parseInt((decimales + '0').slice(0, 2), 10) / 100 : 0);
  }

  function formatoImporte(n) {
    var entero = Math.floor(n), cent = Math.round((n - entero) * 100);
    var t = String(entero).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return t + ',' + ('0' + cent).slice(-2);
  }

  var BANCOS = [
    [/MERCADO\s*PAGO/, 'Mercado Pago'], [/CUENTA\s*DNI/, 'Cuenta DNI'], [/UALA/, 'Ualá'],
    [/BRUBANK/, 'Brubank'], [/NARANJA\s*X/, 'Naranja X'], [/PERSONAL\s*PAY/, 'Personal Pay'],
    [/\bLEMON\b/, 'Lemon'], [/\bPREX\b/, 'Prex'], [/\bMODO\b/, 'MODO'],
    [/GALICIA/, 'Galicia'], [/\bBBVA\b|FRANCES/, 'BBVA'], [/\bMACRO\b/, 'Macro'],
    [/\bICBC\b/, 'ICBC'], [/CREDICOOP/, 'Credicoop'], [/\bHSBC\b/, 'HSBC'],
    [/SUPERVIELLE/, 'Supervielle'], [/HIPOTECARIO/, 'Hipotecario'], [/\bCIUDAD\b/, 'Banco Ciudad'],
    [/PROVINCIA/, 'Banco Provincia'], [/\bNACION\b|\bBNA\b/, 'Banco Nación'],
    [/PATAGONIA/, 'Patagonia'], [/COMAFI/, 'Comafi'], [/COLUMBIA/, 'Columbia'],
    [/SANTANDER/, 'Santander']
  ];

  var RE_NO_IMPORTE = /SALDO|COMISION|COSTO|\bIVA\b|IMPUESTO|LIMITE|DISPONIBLE|CARGO|PERCEPCION|RETENCION/;
  var RE_LABEL_IMPORTE = /IMPORTE|MONTO|TOTAL|TRANSFERISTE|ENVIASTE|PAGASTE|DEPOSITASTE|VALOR|DEPOSITAD/;
  var RE_LABEL_NRO = /(?:N(?:RO|UMERO|UM|°|º|O)?\.?\s*(?:DE\s+)?(?:LA\s+)?(?:TRANSACCION|OPERACION|COMPROBANTE|REFERENCIA|TRANSFERENCIA)|ID\s*(?:DE\s+)?(?:LA\s+)?(?:TRANSACCION|OPERACION|TRANSFERENCIA)|CODIGO\s*(?:DE\s+)?(?:OPERACION|TRANSACCION|REFERENCIA|IDENTIFICACION)|COMPROBANTE\s*(?:N|#)|OPERACION\s*(?:N|#)|TRANSACCION|REFERENCIA)/;
  var RE_ORIGEN = /^(?:DE|DESDE|ORIGEN|CUENTA\s+(?:DE\s+)?ORIGEN|ORDENANTE|EMISOR|REMITENTE|PAGADOR|DATOS\s+DEL\s+(?:ORIGEN|ORDENANTE|ORIGINANTE)|TITULAR)\b/;
  var RE_DESTINO = /^(?:PARA|A(?=:|\s*$)|DESTINO|CUENTA\s+(?:DE\s+)?DESTINO|DESTINATARIO|BENEFICIARIO|RECEPTOR|DATOS\s+DEL\s+(?:DESTINO|DESTINATARIO|BENEFICIARIO))\b/;

  // lineas: [{ t: texto, c: confianza 0-100 }] -> objeto con el mismo formato que Gemini.
  function interpretar(lineasCrudas) {
    var L = lineasCrudas.map(function (l) {
      var arreglado = arreglarNumeros(l.t);
      return { t: arreglado, u: sinAcentos(arreglado), c: l.c == null ? 100 : l.c, d: arreglado.replace(/[^0-9]/g, '') };
    });
    var todo = L.map(function (l) { return l.u; }).join('\n');
    var dudosos = [];
    var dudoso = function (campo, linea) { if (linea && linea.c < 75 && dudosos.indexOf(campo) === -1) dudosos.push(campo); };

    // --- Secciones (origen / destino) ---
    var seccion = '';
    L.forEach(function (l) {
      if (RE_ORIGEN.test(l.u)) seccion = 'origen';
      else if (RE_DESTINO.test(l.u)) seccion = 'destino';
      l.s = seccion;
    });

    // --- Movil Carga ---
    var hayNombre = /M[O0]V[I1L]L\s*CARGA/.test(todo);
    var hayCuit = L.some(function (l) { return l.d.indexOf(EMPRESA.cuit.slice(0, 10)) !== -1; });
    var hayCbu = L.some(function (l) { return l.d.length >= 22 && parecidas(l.d, EMPRESA.cbu, 2); });
    var hayCuenta = L.some(function (l) { return l.d.indexOf(EMPRESA.cuenta) !== -1; });

    // --- Recargamania (RV) ---
    var hayNombreRV = EMPRESA_RV.nombre.test(todo);
    var hayCuitRV = L.some(function (l) { return l.d.indexOf(EMPRESA_RV.cuit.slice(0, 10)) !== -1; });
    var hayCbuRV = L.some(function (l) { return l.d.length >= 22 && parecidas(l.d, EMPRESA_RV.cbu, 2); });
    var esRV = hayNombreRV || hayCuitRV || hayCbuRV;
    var esMacro = /\bMACRO\b/.test(todo);

    // --- Tipo ---
    var tipo = 'otro';
    if ((/DEPOSIT/.test(todo) && /EFECTIVO|CAJERO|\bATM\b|TERMINAL|BUZON/.test(todo)) && !/TRANSFERENCIA/.test(todo)) {
      tipo = 'deposito_efectivo';
    } else if (/TRANSFER|ENVIASTE|\bCVU\b|\bCBU\b|ALIAS|PAGASTE|COMPROBANTE DE PAGO|ENVIO DE DINERO/.test(todo)) {
      tipo = 'transferencia';
    }

    // --- Fecha (primero las líneas que dicen "fecha") ---
    var fecha = '', lineaFecha = null;
    var ordenFecha = L.filter(function (l) { return /FECHA/.test(l.u); }).concat(L);
    for (var i = 0; i < ordenFecha.length && !fecha; i++) {
      var l = ordenFecha[i];
      var f = buscarFecha(l.u);
      if (!f && /FECHA/.test(l.u)) {
        var sig = L[L.indexOf(l) + 1];
        if (sig) { f = buscarFecha(sig.u); if (f) l = sig; }
      }
      if (f) { fecha = f; lineaFecha = l; }
    }
    dudoso('fecha', lineaFecha);

    // --- Importe ---
    var importe = null, lineaImporte = null, conEtiqueta = false, signoSeguro = false;
    function montoEn(l, permitirSinSigno) {
      signoSeguro = false;
      if (!l || RE_NO_IMPORTE.test(l.u)) return null;
      var m = l.t.match(RE_MONTO) || l.u.match(RE_MONTO);
      if (m) { signoSeguro = m[1] === '$' || m[1] === 'ARS'; return aNumero(m[2]); }
      if (permitirSinSigno) {
        var sinFecha = l.t.replace(/\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}/g, ' ');
        var m2 = sinFecha.match(RE_NUMERO);
        if (m2) return aNumero(m2[1]);
      }
      return null;
    }
    for (i = 0; i < L.length && importe === null; i++) {
      if (!RE_LABEL_IMPORTE.test(L[i].u) || RE_NO_IMPORTE.test(L[i].u)) continue;
      var v = montoEn(L[i], true);
      var donde = L[i];
      if (!v && L[i + 1]) { v = montoEn(L[i + 1], true); donde = L[i + 1]; }
      if (v) { importe = v; lineaImporte = donde; conEtiqueta = true; }
    }
    for (i = 0; i < L.length && importe === null; i++) {
      v = montoEn(L[i], false);
      if (v) { importe = v; lineaImporte = L[i]; conEtiqueta = signoSeguro; }
    }
    // Sin etiqueta ("Importe", "Monto"…) ni un "$" claro, o con la línea mal leída: dudoso.
    if (importe !== null && !conEtiqueta) dudosos.push('importe');
    dudoso('importe', lineaImporte);

    // --- DNI / CUIT de quien paga ---
    var candidatos = [];
    L.forEach(function (l, idx) {
      var trozos = l.t.match(/\d[\d.\- ]{5,15}\d/g) || [];
      trozos.forEach(function (tr) {
        var d = tr.replace(/[^0-9]/g, '');
        var previa = L[idx - 1] && L[idx - 1].d.length < 6 ? L[idx - 1].u : '';
        var etiqueta = /CUIT|CUIL|CDI|DNI|DOCUMENTO|D\.N\.I/.test(l.u) || /^(?:CUIT|CUIL|CDI|DNI|DOCUMENTO)\b/.test(previa);
        var etiquetaDni = /DNI|DOCUMENTO|D\.N\.I/.test(l.u) || /^(?:DNI|DOCUMENTO)\b/.test(previa);
        if (d.length === 11 && cuitValido(d)) {
          if (d === EMPRESA.cuit || d === EMPRESA_RV.cuit) return;
          candidatos.push({ d: d, l: l, puntos: 3 + (etiqueta ? 1 : 0), validado: true });
        } else if (etiqueta && d.length === 11 && /^(20|23|24|27|30|33|34)/.test(d)) {
          if (d.slice(0, 10) === EMPRESA.cuit.slice(0, 10) || d.slice(0, 10) === EMPRESA_RV.cuit.slice(0, 10)) return;
          candidatos.push({ d: d, l: l, puntos: 2, validado: false });
        } else if (etiquetaDni && (d.length === 7 || d.length === 8)) {
          candidatos.push({ d: d, l: l, puntos: 2, validado: false });
        }
      });
    });
    candidatos.forEach(function (c) {
      if (c.l.s === 'origen') c.puntos += 2;
      if (c.l.s === 'destino') c.puntos -= 3;
    });
    candidatos.sort(function (a, b) { return b.puntos - a.puntos; });
    var doc = candidatos[0] && candidatos[0].puntos > 0 ? candidatos[0] : null;
    if (doc && !doc.validado) dudosos.push('documento_origen');
    if (doc) dudoso('documento_origen', doc.l);

    // --- Nombre de quien paga (la primera línea de "palabras" en la sección origen) ---
    var nombreOrigen = '';
    for (i = 0; i < L.length && !nombreOrigen; i++) {
      l = L[i];
      if (l.s !== 'origen' || RE_ORIGEN.test(l.u) || /\d/.test(l.u)) continue;
      if (/^[A-ZÑ ]{5,}$/.test(l.u) && l.u.trim().split(/\s+/).length >= 2 &&
          !BANCOS.some(function (b) { return b[0].test(l.u); }) && !/CUENTA|CAJA|AHORRO|CORRIENTE/.test(l.u)) {
        nombreOrigen = l.t.trim();
      }
    }

    // --- Nro de operación / transacción ---
    var nro = '', lineaNro = null;
    for (i = 0; i < L.length && !nro; i++) {
      if (!RE_LABEL_NRO.test(L[i].u) || /CONTROL/.test(L[i].u)) continue;
      if (tipo === 'deposito_efectivo' && !/TRANSACC/.test(L[i].u)) continue;
      var resto = L[i].u.replace(RE_LABEL_NRO, '|').split('|').slice(1).join(' ');
      var m = resto.match(/[A-Z0-9][A-Z0-9\-]{3,}/g) || [];
      var tok = m.filter(function (x) { return (x.match(/\d/g) || []).length >= 4; })[0];
      var de = L[i];
      if (!tok && L[i + 1]) {
        m = L[i + 1].u.match(/[A-Z0-9][A-Z0-9\-]{3,}/g) || [];
        tok = m.filter(function (x) { return (x.match(/\d/g) || []).length >= 4; })[0];
        de = L[i + 1];
      }
      if (tok) { nro = tok.replace(/-/g, ''); lineaNro = de; }
    }
    // Ticket de depósito del Banco Macro (RV): el número es el de "Operación" (~10 dígitos)
    // y la sucursal son los 3 primeros números del renglón de abajo de "Terminal".
    var sucursal = '';
    if (tipo === 'deposito_efectivo' && esMacro) {
      for (i = 0; i < L.length; i++) {
        if (!/OPERACI[O0]N/.test(L[i].u)) continue;
        var mOp = L[i].u.replace(/.*OPERACI[O0]N/, '').match(/\d[\d ]{6,14}\d/);
        var deOp = L[i];
        if (!mOp && L[i + 1]) { mOp = L[i + 1].u.match(/\d[\d ]{6,14}\d/); deOp = L[i + 1]; }
        if (mOp) { nro = mOp[0].replace(/\s/g, ''); lineaNro = deOp; break; }
      }
      for (i = 0; i < L.length - 1; i++) {
        if (/TERMINAL/.test(L[i].u) && L[i + 1].d.length >= 3) { sucursal = L[i + 1].d.slice(0, 3); break; }
      }
    }
    dudoso('nro_operacion', lineaNro);

    // --- Banco que emitió el comprobante ---
    var entidad = '';
    var cabecera = L.slice(0, 8).map(function (x) { return x.u; }).join('\n');
    var encontrados = BANCOS.filter(function (b) { return b[0].test(todo); });
    var enCabecera = BANCOS.filter(function (b) { return b[0].test(cabecera); });
    if (enCabecera.length) entidad = enCabecera[0][1];
    else if (encontrados.length) entidad = encontrados[0][1];
    if (tipo === 'deposito_efectivo' && /PATAGONIA/.test(todo)) entidad = 'Patagonia';

    var esMovil = hayNombre || hayCuit || hayCbu || hayCuenta;
    // Un depósito por ventanilla del Macro sin Movil Carga a la vista: casi seguro es a RV
    // (la cuenta de FC es Santander / Patagonia). Se deja el destino vacío y el servidor
    // lo toma como "probable RV" y avisa que se confirme.
    var depositoMacro = !esMovil && !esRV && tipo === 'deposito_efectivo' && esMacro;

    // Si no aparece ninguna de las dos empresas y en la sección "destino" hay un CUIT
    // válido de otro, se informa como destinatario (la app avisa que no es a ninguna).
    var otroCuit = '', otroNombre = '';
    if (!esMovil && !esRV && !depositoMacro) {
      var enDestino = candidatos.filter(function (c) { return c.validado && c.l.s === 'destino'; })[0];
      if (enDestino) {
        otroCuit = enDestino.d;
        for (i = 0; i < L.length && !otroNombre; i++) {
          if (L[i].s === 'destino' && !RE_DESTINO.test(L[i].u) && !/\d/.test(L[i].u) && /[A-Z]{3,}/.test(L[i].u)) {
            otroNombre = L[i].t.trim();
          }
        }
      }
    }

    var ex = {
      es_comprobante: importe !== null && Boolean(fecha || nro || doc || esMovil || esRV),
      tipo: tipo,
      entidad: entidad,
      fecha: fecha,
      importe: importe !== null ? formatoImporte(importe) : '',
      documento_origen: doc ? doc.d : '',
      nombre_origen: nombreOrigen,
      // Si no figura Movil Carga por ningún lado, se informa un destino "otro" para que la
      // app avise que no es a Movil Carga, igual que con Gemini (queda el botón "Agregar igual").
      nombre_destino: hayNombre ? 'Movil Carga' : esRV ? 'Recargamania' : depositoMacro ? '' :
        (otroNombre || (esMovil ? '' : 'no figura Movil Carga, Recargamania ni sus CUIT o CBU')),
      cuit_destino: hayCuit ? EMPRESA.cuit : hayCuitRV ? EMPRESA_RV.cuit : otroCuit,
      banco_destino: (hayCbu || (esMovil && /SANTANDER/.test(todo))) ? 'Santander' : (hayCuenta ? 'Patagonia' :
        (esRV || depositoMacro) ? 'Macro' : ''),
      cbu_destino: hayCbu ? EMPRESA.cbu : hayCbuRV ? EMPRESA_RV.cbu : '',
      cuenta_destino: hayCuenta ? EMPRESA.cuenta : '',
      nro_operacion: nro,
      sucursal: sucursal,
      dudosos: dudosos
    };
    // "Ticket Pago a Distribuidor" de Full Carga (pago a proveedores): no es un depósito.
    if (/PAGO\s*A\s*DISTRIBUIDOR/.test(todo)) {
      var mCom = todo.match(/COMERCIO:?\s*(\d{3,})/);
      var mTrn = todo.match(/TRANSACC?ION:?\s*(\d{6,})/);
      var mDis = todo.match(/DISTRIBUIDOR\s+DESTINO:?\s*(\d+)/);
      ex.tipo = 'pago_distribuidor';
      ex.es_comprobante = importe !== null;
      ex.documento_origen = mCom ? mCom[1] : '';
      ex.nro_operacion = mTrn ? mTrn[1] : nro;
      ex.cuenta_destino = mDis ? mDis[1] : '';
    }
    return ex;
  }

  // ---------- Entrada principal ----------
  function esPdf(f) { return f.type === 'application/pdf' || /\.pdf$/i.test(f.name || ''); }

  function leer(archivo) {
    var t0 = Date.now();
    var trabajo;
    if (esPdf(archivo)) {
      trabajo = leerPdf(archivo);
    } else {
      trabajo = createImageBitmap(archivo).then(function (bmp) {
        return leerImagen(bmp, bmp.width, bmp.height).then(function (r) {
          if (bmp.close) bmp.close();
          return r;
        });
      });
    }
    return trabajo.then(function (r) {
      var ex = interpretar(r.lineas);
      return {
        util: ex.es_comprobante,
        extraido: ex,
        texto: r.lineas.map(function (l) { return l.t; }).join('\n'),
        fuente: r.fuente,
        ms: Date.now() - t0
      };
    });
  }

  // ---------- Comparar con Gemini (para ir ajustando las reglas) ----------
  function claveDoc(d) {
    d = String(d || '').replace(/[^0-9]/g, '');
    if (d.length === 11 && !/^3/.test(d)) return d.slice(2, 10);
    if (d.length === 7) return '0' + d;
    return d;
  }
  function claveFecha(f) {
    var m = String(f || '').match(/(\d{1,2})\D+(\d{1,2})\D+(\d{2,4})/);
    if (!m) return '';
    var a = +m[3];
    if (a < 100) a += 2000;
    return (+m[1]) + '/' + (+m[2]) + '/' + a;
  }
  function claveImporte(i) {
    var s = String(i || '').replace(/[^0-9.,]/g, '');
    if (!s) return '';
    var n = aNumero(s);
    return n === null ? '' : String(Math.round(n * 100) / 100);
  }
  var CAMPOS = [
    ['tipo', function (v) { return String(v || ''); }],
    ['fecha', claveFecha],
    ['importe', claveImporte],
    ['documento_origen', claveDoc],
    ['nro_operacion', function (v) { return String(v || '').replace(/[^0-9A-Z]/gi, '').toUpperCase(); }],
    ['es_a_movil_carga', null]
  ];
  function aMovil(ex) {
    return Boolean(/M[OÓ]VIL\s*CARGA/i.test(ex.nombre_destino || '') ||
      String(ex.cuit_destino || '').replace(/\D/g, '') === EMPRESA.cuit ||
      String(ex.cbu_destino || '').replace(/\D/g, '') === EMPRESA.cbu ||
      String(ex.cuenta_destino || '').indexOf(EMPRESA.cuenta) !== -1);
  }
  function comparar(local, gemini) {
    var iguales = [], distintos = [];
    CAMPOS.forEach(function (c) {
      var a, b;
      if (c[0] === 'es_a_movil_carga') { a = aMovil(local) ? 'si' : 'no'; b = aMovil(gemini) ? 'si' : 'no'; }
      else { a = c[1](local[c[0]]); b = c[1](gemini[c[0]]); }
      // En transferencias el nro no se usa (va siempre 1): no cuenta para el puntaje.
      if (c[0] === 'nro_operacion' && gemini.tipo !== 'deposito_efectivo') return;
      if (a === b) iguales.push(c[0]);
      else distintos.push({ campo: c[0], local: a, gemini: b });
    });
    return { iguales: iguales, distintos: distintos };
  }

  // Texto corto para mostrar lo que leyó ("$ 25.000,00 · 29/10/2026 · DNI 12345678").
  function resumen(ex) {
    return [
      ex.importe && '$ ' + ex.importe,
      ex.fecha,
      ex.documento_origen && (ex.documento_origen.length === 11 ? 'CUIT ' : 'DNI ') + ex.documento_origen,
      ex.tipo === 'deposito_efectivo' && ex.nro_operacion && 'Transacción ' + ex.nro_operacion
    ].filter(Boolean).join(' · ');
  }

  window.LectorLocal = { leer: leer, interpretar: interpretar, comparar: comparar, resumen: resumen };
})();
