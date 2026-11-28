/* =========================================================================
   ConfereAI — Ferramenta: Precificação (etiquetas De/Por)
   Compara as planilhas de Produtos do Infarma (uma por loja) com a base de
   preços do dia anterior, separa o que baixou, subiu ou é novo em cada loja
   e monta as etiquetas prontas para imprimir (A4 ou térmica 80 mm).
   A comparação é feita pelo código interno do produto, que não muda.
   Registrada como window.__tool_init_precificacao — chamada pelo router.
   ========================================================================= */

window.__tool_init_precificacao = function(){

/* =========================================================================
   REGRAS (sem acesso à tela; testadas em tests/precificacao.test.cjs)
   ========================================================================= */
var LOJA_NOMES = { 1: 'LOJA 1 JIE', 2: 'LOJA 2 MEG 1', 3: 'LOJA 3 L E', 6: 'LOJA 6 MEG 5', 7: 'LOJA 7 MEG 4' };
var BASE_COLUNAS = ['loja', 'codigo', 'ean', 'descricao', 'classificacao', 'estoque', 'venda', 'data_ref'];
var TIPOS = { down: ['Baixou', 'p-down'], up: ['Subiu', 'p-up'], new: ['Novo', 'p-new'], eq: ['Igual', 'p-eq'] };

function chave(loja, codigo){ return loja + '|' + codigo; }
function nomeLoja(loja){ return LOJA_NOMES[loja] || ('LOJA ' + loja); }

// Número em qualquer formato que o Infarma ou o Excel entregam: 22.99, 7,49, 1.299,90 ou número.
function brNum(valor){
  if(typeof valor === 'number') return valor;
  var s = String(valor == null ? '' : valor).trim();
  if(/^-?\d+(\.\d+)?$/.test(s)) return parseFloat(s);
  if(/^-?[\d.]*\d,\d+$/.test(s)) return parseFloat(s.replace(/\./g, '').replace(',', '.'));
  return NaN;
}

function dataHoje(agora){
  var d = agora || new Date();
  return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear();
}
function dataIso(br){
  var m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(br || '');
  return m ? m[3] + '-' + m[2] + '-' + m[1] : '';
}
function precoCsv(v){ return v == null ? '' : v.toFixed(2).replace('.', ','); }
function semPontoVirgula(s){ return String(s || '').replace(/;/g, ','); }

// Dígito verificador de EAN-8 e EAN-13.
function eanValido(c){
  if(!/^\d{8}$|^\d{13}$/.test(c)) return false;
  var d = c.split('').map(Number), chk = d.pop(), s = 0;
  d.reverse().forEach(function(n, i){ s += n * (i % 2 === 0 ? 3 : 1); });
  return (10 - s % 10) % 10 === chk;
}

// Código que vai para o código de barras: tira o zero extra de EAN de 14 dígitos; ignora código interno preenchido com zeros.
function codigoBarras(ean){
  var e = String(ean || '').trim();
  if(e.length < 6 || /^0{4,}/.test(e)) return '';
  return e.replace(/^0(?=\d{13}$)/, '');
}

// Nome que sai na etiqueta: sem o "*" do início e sem o "( P )" do fim.
function nomeEtiqueta(desc){ return String(desc || '').replace(/^\*+/, '').replace(/\(\s*P\s*\)\s*$/, '').trim(); }

/* ---------- Base (CSV gerado por esta ferramenta) ---------- */
function lerBaseCsv(texto){
  var linhas = String(texto).replace(/^﻿/, '').split(/\r?\n/);
  var cab = linhas[0].split(';').map(function(h){ return h.trim().toLowerCase(); });
  function ix(n){ return cab.indexOf(n); }
  if(ix('ean') < 0 || ix('codigo') < 0 || ix('venda') < 0 || ix('loja') < 0){
    throw new Error('este não é um arquivo de base desta ferramenta (faltam as colunas loja, codigo, ean e venda).');
  }
  var recs = [], data = '';
  for(var i = 1; i < linhas.length; i++){
    if(!linhas[i].trim()) continue;
    var c = linhas[i].split(';'), v = brNum(c[ix('venda')]);
    if(isNaN(v)) continue;
    if(!data && ix('data_ref') >= 0) data = c[ix('data_ref')] || '';
    recs.push({
      loja: Number(c[ix('loja')]), codigo: String(c[ix('codigo')]).trim(), ean: String(c[ix('ean')] || '').trim(),
      descricao: ix('descricao') >= 0 ? c[ix('descricao')] || '' : '',
      classificacao: ix('classificacao') >= 0 ? c[ix('classificacao')] || '' : '',
      estoque: ix('estoque') >= 0 ? parseInt(c[ix('estoque')], 10) || 0 : 0, venda: v
    });
  }
  return { recs: recs, data: data };
}

function paraMapa(recs){ var m = new Map(); recs.forEach(function(r){ m.set(chave(r.loja, r.codigo), r); }); return m; }
function lojasDaBase(mapa){
  var s = new Set(); mapa.forEach(function(r){ s.add(r.loja); });
  return Array.from(s).sort(function(a, b){ return a - b; });
}

function baseParaCsv(mapa, data){
  var linhas = Array.from(mapa.values()).sort(function(a, b){
    return a.loja - b.loja || String(a.codigo).localeCompare(String(b.codigo), undefined, { numeric: true });
  }).map(function(r){
    return [r.loja, r.codigo, r.ean || '', semPontoVirgula(r.descricao), semPontoVirgula(r.classificacao), r.estoque || 0, precoCsv(r.venda), data].join(';');
  });
  return [BASE_COLUNAS.join(';')].concat(linhas).join('\n');
}

/* ---------- Planilha "Produtos" do Infarma (matriz de linhas × colunas) ---------- */
function linhaCabecalho(linhas){
  return linhas.findIndex(function(r){
    return (r || []).some(function(c){ return String(c).trim() === 'Código'; }) &&
           (r || []).some(function(c){ return /Prc\.?\s*Venda/i.test(String(c)); });
  });
}

function lerPlanilhaMatriz(linhas){
  var hi = linhaCabecalho(linhas);
  if(hi < 0) throw new Error('não achei as colunas "Código" e "Prc. Venda". Exporte pela tela Estoque › Produtos › Planilha.');
  var H = linhas[hi].map(function(c){ return String(c).trim(); });
  function col(re){ return H.findIndex(function(h){ return re.test(h); }); }
  var cC = col(/^Código$/), cE = col(/Barras/i), cD = col(/^Descri/i), cK = col(/^Classifica/i), cS = col(/Est\.?\s*Disp/i), cV = col(/Prc\.?\s*Venda/i);
  var recs = [];
  linhas.slice(hi + 1).forEach(function(r){
    r = r || [];
    var codigo = String(r[cC] == null ? '' : r[cC]).trim(), v = brNum(r[cV]);
    if(!codigo || isNaN(v)) return;
    var ean = cE >= 0 ? String(r[cE] == null ? '' : r[cE]).trim() : '';
    if(/e\+/i.test(ean)) ean = Number(r[cE]).toFixed(0);
    recs.push({
      codigo: codigo, ean: ean,
      descricao: cD >= 0 ? String(r[cD] == null ? '' : r[cD]).trim() : '',
      classificacao: cK >= 0 ? String(r[cK] == null ? '' : r[cK]).trim() : '',
      estoque: cS >= 0 ? Math.round(brNum(r[cS]) || 0) : 0,
      venda: Math.round(v * 100) / 100
    });
  });
  return recs;
}

/* ---------- Data das planilhas (vai no rodapé das folhas de etiquetas) ---------- */
function dataValida(d, m, a){ var x = new Date(a, m - 1, d); return a >= 2000 && a <= 2099 && x.getMonth() === m - 1 && x.getDate() === d; }

// Datas escritas num texto, como dd/mm/aaaa: aceita 24/11/2026, 24-11-2026, 24.11.2026, 24_11_2026 e 2026-11-24.
function acharDatas(texto){
  var s = String(texto == null ? '' : texto), achadas = [], m;
  function guardar(d, mes, a){ if(dataValida(d, mes, a)) achadas.push(String(d).padStart(2, '0') + '/' + String(mes).padStart(2, '0') + '/' + a); }
  var dma = /(?:^|\D)(\d{1,2})[\/.\-_](\d{1,2})[\/.\-_](\d{4})(?!\d)/g;
  while((m = dma.exec(s))) guardar(Number(m[1]), Number(m[2]), Number(m[3]));
  var amd = /(?:^|\D)(\d{4})[\/.\-_](\d{2})[\/.\-_](\d{2})(?!\d)/g;
  while((m = amd.exec(s))) guardar(Number(m[3]), Number(m[2]), Number(m[1]));
  return achadas;
}
function maisRecente(datas){ return datas.slice().sort(function(a, b){ return dataIso(b).localeCompare(dataIso(a)); })[0] || ''; }

// Data escrita no cabeçalho da planilha (linhas acima das colunas), se o Infarma colocar.
function dataNaPlanilha(linhas){
  var hi = linhaCabecalho(linhas), datas = [];
  linhas.slice(0, Math.max(hi, 0)).forEach(function(r){ (r || []).forEach(function(c){ datas = datas.concat(acharDatas(c)); }); });
  return maisRecente(datas);
}

// De qual dia é a planilha: a data escrita nela, a do nome do arquivo ou o dia em que o arquivo foi salvo.
function dataDoArquivo(f){
  if(f.dentro) return { data: f.dentro, origem: 'pela data escrita na planilha' };
  var n = maisRecente(acharDatas(f.nome));
  if(n) return { data: n, origem: 'pela data no nome do arquivo' };
  if(f.salvo) return { data: dataHoje(new Date(f.salvo)), origem: 'pelo dia em que a planilha foi salva' };
  return null;
}

// Data das etiquetas: a das planilhas usadas (a mais recente, com aviso se forem de dias diferentes); sem planilha, a de hoje.
function dataDasEtiquetas(arquivos, hoje){
  var usados = arquivos.filter(function(f){ return !f.erro && f.loja && f.data; });
  if(!usados.length) return { data: hoje, origem: 'data de hoje', aviso: '' };
  var datas = [];
  usados.forEach(function(f){ if(datas.indexOf(f.data.data) < 0) datas.push(f.data.data); });
  var d = maisRecente(datas), dono = usados.filter(function(f){ return f.data.data === d; })[0];
  var aviso = datas.length > 1 ? 'As planilhas são de dias diferentes: ' + usados.map(function(f){ return '<b>' + f.nome + '</b> (' + f.data.data + ')'; }).join(', ') +
    '. As etiquetas saem com ' + d + '. Confira se carregou os arquivos certos.' : '';
  return { data: d, origem: dono.data.origem, aviso: aviso };
}

function lojaPeloNome(nome){ var m = /loja\s*0*(\d+)/i.exec(nome || ''); return m ? Number(m[1]) : null; }

// A planilha não diz de qual loja é: compara o estoque com o da base. A loja certa bate em 90%+; as outras, em ~25%.
function detectarLoja(recs, base){
  if(!base) return null;
  var melhor = null;
  lojasDaBase(base).forEach(function(l){
    var n = 0, ok = 0;
    recs.forEach(function(r){ var b = base.get(chave(l, r.codigo)); if(!b) return; n++; if(b.estoque === r.estoque) ok++; });
    var p = n ? ok / n : 0;
    if(!melhor || p > melhor.p) melhor = { loja: l, p: p, n: n };
  });
  return melhor && melhor.p >= 0.6 && melhor.n >= 50 ? melhor : null;
}

// arquivos: [{ nome, loja, recs }]. Devolve as linhas comparadas e os avisos.
function conciliar(arquivos, base){
  var linhas = [], avisos = [], vistas = {};
  arquivos.forEach(function(f){
    if(f.erro || !f.recs || !f.recs.length) return;
    if(!f.loja){ avisos.push('Escolha a loja do arquivo <b>' + f.nome + '</b>. Enquanto isso ele fica de fora.'); return; }
    if(vistas[f.loja]) avisos.push('Dois arquivos foram marcados como <b>' + nomeLoja(f.loja) + '</b>: ' + vistas[f.loja] + ' e ' + f.nome + '. Confira.');
    vistas[f.loja] = f.nome;
    f.recs.forEach(function(n){
      var o = base.get(chave(f.loja, n.codigo)), tipo = 'new';
      if(o){ var d = Math.round((n.venda - o.venda) * 100); tipo = d < 0 ? 'down' : d > 0 ? 'up' : 'eq'; }
      linhas.push(Object.assign({}, n, { loja: f.loja, ean: n.ean || (o && o.ean) || '', de: o ? o.venda : null, por: n.venda, tipo: tipo }));
    });
  });
  var faltam = lojasDaBase(base).filter(function(l){ return !vistas[l]; });
  if(arquivos.length && faltam.length) avisos.push('Sem planilha hoje para: ' + faltam.map(nomeLoja).join(', ') + '.');
  return { linhas: linhas, avisos: avisos };
}

// Base nova: preço e estoque de hoje; produto que sumiu da planilha da loja fica com estoque 0 e o último preço.
function atualizarBase(base, arquivos){
  var m = new Map(base);
  arquivos.forEach(function(f){
    if(f.erro || !f.loja || !f.recs) return;
    var hoje = new Set();
    f.recs.forEach(function(n){
      var k = chave(f.loja, n.codigo), o = m.get(k) || {};
      hoje.add(n.codigo);
      m.set(k, Object.assign({}, o, n, { loja: f.loja, ean: n.ean || o.ean || '' }));
    });
    m.forEach(function(r, k){ if(r.loja === f.loja && !hoje.has(r.codigo) && r.estoque !== 0) m.set(k, Object.assign({}, r, { estoque: 0 })); });
  });
  return m;
}

function filtrar(linhas, f){
  var q = String(f.busca || '').trim().toUpperCase(), min = Number(f.minimo) || 0;
  return linhas.filter(function(r){
    if(f.loja !== 'todas' && f.loja != null && r.loja !== f.loja) return false;
    if(f.tipo === 'down' && r.tipo !== 'down') return false;
    if(f.tipo === 'up' && r.tipo !== 'up') return false;
    if(f.tipo === 'new' && r.tipo !== 'new') return false;
    if(f.tipo === 'changed' && r.tipo === 'eq') return false;
    if(f.classe && r.classificacao !== f.classe) return false;
    if(f.soEstoque && !(r.estoque > 0)) return false;
    if(r.por < min || (r.de != null && r.de < min)) return false;
    if(q && !(r.descricao.toUpperCase().includes(q) || String(r.codigo).includes(q) || String(r.ean || '').includes(q))) return false;
    return true;
  });
}

// Etiqueta digitada à mão. Devolve { etiqueta } ou { erro }. O preço anterior só vale se for maior que o atual.
function criarEtiquetaManual(d){
  var desc = String(d.descricao || '').trim();
  var por = brNum(String(d.por == null ? '' : d.por).replace(/^R\$\s*/, ''));
  var deTexto = String(d.de == null ? '' : d.de).replace(/^R\$\s*/, '').trim();
  var de = deTexto ? brNum(deTexto) : null;
  if(!desc) return { erro: 'Preencha a descrição.' };
  if(isNaN(por) || por <= 0) return { erro: 'Preencha o preço com um valor maior que zero (ex.: 19,99).' };
  if(de != null && (isNaN(de) || de <= 0)) return { erro: 'O preço anterior não é um valor válido.' };
  if(de != null && Math.round(de * 100) <= Math.round(por * 100)) return { erro: 'O preço anterior precisa ser maior que o preço atual. Se não baixou, deixe em branco.' };
  var qtd = Math.max(1, Math.min(200, parseInt(d.quantidade, 10) || 1));
  por = Math.round(por * 100) / 100;
  if(de != null) de = Math.round(de * 100) / 100;
  return { etiqueta: {
    manual: true, loja: Number(d.loja) || null, codigo: String(d.codigo || '').trim(), ean: String(d.ean || '').replace(/\D/g, ''),
    descricao: desc.toUpperCase(), classificacao: '', estoque: qtd, quantidade: qtd,
    de: de, por: por, tipo: de != null ? 'down' : 'eq'
  } };
}

function contar(linhas){
  var c = { down: 0, up: 0, new: 0, eq: 0 };
  linhas.forEach(function(r){ c[r.tipo]++; });
  return c;
}

/* ---------- Folhas de impressão ---------- */
// Medidas em mm. A área útil é o papel menos a margem; "titulo" é a altura do nome da loja no alto do bloco.
var PAPEIS = {
  a4:      { nome: 'A4', css: 'A4', largura: 210, altura: 297, margem: 6, titulo: 8 },
  termica: { nome: '80 × 297 mm', css: '80mm 297mm', largura: 80, altura: 297, margem: 4, titulo: 11 }
};
var VAO = 2;           // espaço entre etiquetas
var ENTRE_GRUPOS = 4;  // espaço antes de uma loja que começa no meio da folha
var RODAPE = 4;        // faixa do número da folha
var FOLGA = 1;         // sobra para o arredondamento do navegador não criar folha em branco

// Divide as etiquetas em folhas, do jeito que vão sair na impressora. grupos: [{ titulo, itens, partes? }].
// Cada folha começa com o nome da loja (repetido quando ela continua da folha anterior); a loja
// seguinte começa na mesma folha só se couberem o nome e pelo menos uma linha de etiquetas.
// partes: [{ itens, lw }] quando a loja tem etiquetas de larguras diferentes (ex.: ofertas e depois
// as sem oferta). Cada parte ocupa linhas inteiras, com o número de colunas da sua largura.
function paginar(grupos, lw, lh, papel){
  var p = PAPEIS[papel] || PAPEIS.a4;
  var largura = p.largura - 2 * p.margem, altura = p.altura - 2 * p.margem - FOLGA, util = altura - RODAPE;
  function colunasPara(w){ return Math.max(1, Math.floor((largura + VAO) / (w + VAO))); }
  function linhasQueCabem(usado){ return Math.max(1, Math.floor((util - usado + VAO) / (lh + VAO))); }
  var colunas = colunasPara(lw);
  var folhas = [], folha = null, usado = 0;
  grupos.forEach(function(g){
    var partes = (g.partes || [{ itens: g.itens, lw: lw }]).filter(function(pt){ return pt.itens.length; });
    var total = partes.reduce(function(t, pt){ return t + pt.itens.length; }, 0);
    var feitos = 0, bloco = null;
    partes.forEach(function(pt){
      var col = colunasPara(pt.lw || lw), i = 0;
      while(i < pt.itens.length){
        if(!bloco){
          var antes = folha ? ENTRE_GRUPOS : 0;
          if(!folha || usado + antes + p.titulo + lh > util){ folha = { blocos: [] }; folhas.push(folha); usado = 0; antes = 0; }
          usado += antes + p.titulo;
          bloco = { titulo: g.titulo, total: total, continua: feitos > 0, itens: [], partes: [] };
          folha.blocos.push(bloco);
        }
        var vao = bloco.itens.length ? VAO : 0;
        var cabem = Math.floor((util - usado - vao + VAO) / (lh + VAO));
        if(cabem < 1){ bloco = null; folha = null; continue; }
        var n = Math.min(cabem * col, pt.itens.length - i), pedaco = pt.itens.slice(i, i + n);
        bloco.partes.push({ lw: pt.lw || lw, colunas: col, itens: pedaco });
        bloco.itens = bloco.itens.concat(pedaco);
        var linhas = Math.ceil(n / col);
        usado += vao + linhas * lh + (linhas - 1) * VAO;
        i += n; feitos += n;
        if(i < pt.itens.length){ bloco = null; folha = null; }
      }
    });
  });
  return { folhas: folhas, colunas: colunas, porFolha: colunas * linhasQueCabem(p.titulo), largura: largura, altura: altura };
}

/* ======================== INTERFACE ======================== */

var LOGO_URL = 'ferramentas/precificacao/logo_etiqueta.png';
var FONTES_URL = 'https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@700;800&family=Inter:wght@500;700&family=JetBrains+Mono:wght@400;600&display=swap';
var JSBARCODE_URL = 'https://cdnjs.cloudflare.com/ajax/libs/jsbarcode/3.11.6/JsBarcode.all.min.js';

// Visual das etiquetas: usado na prévia e na janela de impressão.
var LABEL_CSS = [
  '.prec-sheet{--f-display:"Barlow Condensed","Arial Narrow",Arial,sans-serif;--f-body:"Inter",system-ui,Arial,sans-serif;--f-mono:"JetBrains Mono",Consolas,monospace;background:#fff;color:#111;padding:8mm;display:flex;flex-direction:column;gap:6mm}',
  '.prec-sheet *{box-sizing:border-box}',
  // Uma folha = a área de impressão do papel; as medidas vêm de paginar(), para a conta e a impressão baterem.
  '.prec-sheet .folha{position:relative;flex:none;width:var(--fw);height:var(--fh);overflow:hidden;background:#fff}',
  '.prec-sheet .folha-n{position:absolute;right:0;bottom:0;font:500 6.5pt/1 var(--f-body);color:#99a;letter-spacing:.03em;white-space:nowrap}',
  '.prec-sheet .folha-n .sep{margin:0 1.5mm}',
  '.prec-sheet .grp + .grp{margin-top:' + ENTRE_GRUPOS + 'mm}',
  '.prec-sheet .grid{display:grid;gap:' + VAO + 'mm;justify-content:start}',
  '.prec-sheet .grid + .grid{margin-top:' + VAO + 'mm}',
  '.prec-sheet .grp-h{height:' + (PAPEIS.a4.titulo - 1.5) + 'mm;margin:0 0 1.5mm;font:800 15pt/1 var(--f-display);text-transform:uppercase;letter-spacing:.03em;color:#111;display:flex;align-items:baseline;gap:4mm;border-bottom:1.5px solid #111;padding-bottom:.8mm;white-space:nowrap;overflow:hidden}',
  '.prec-sheet .grp-t{font:inherit;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis}',
  '.prec-sheet .grp-h span{flex:none;font:500 8pt/1 var(--f-body);color:#555;text-transform:none;letter-spacing:0}',
  '.prec-sheet .empty{padding:30px;text-align:center;color:#555;font:13px var(--f-body)}',
  '.lbl{-webkit-print-color-adjust:exact;print-color-adjust:exact;width:var(--lw);height:var(--lh);border:1px dashed #9aa;border-radius:0;padding:2mm 2.5mm;display:flex;flex-direction:column;overflow:hidden;break-inside:avoid;background:#fff;color:#111}',
  '.lbl .top{display:flex;gap:2mm;align-items:center}',
  '.lbl .logo{flex:none;height:calc(var(--s)*8mm);width:auto;display:block}',
  '.lbl .name{flex:1;min-width:0;font:700 calc(var(--s)*8.5pt)/1.15 var(--f-body);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;text-transform:uppercase}',
  '.lbl .prices{display:flex;align-items:flex-end;justify-content:space-between;gap:2mm;margin-top:auto}',
  '.lbl .de{font:500 calc(var(--s)*8pt)/1 var(--f-body);color:#444}',
  '.lbl .de s{text-decoration-thickness:.75px}',
  '.lbl .por{display:flex;align-items:flex-start;gap:.6mm;font-family:var(--f-display);font-weight:800;line-height:.85;color:#111}',
  '.lbl .por .rs{font-size:calc(var(--s)*10pt);margin-top:1mm}',
  '.lbl .por .val{font-size:calc(var(--s)*30pt)}',
  '.lbl .por .cents{font-size:calc(var(--s)*15pt)}',
  '.lbl .tr{display:flex;flex-direction:column;align-items:flex-end;gap:.8mm;align-self:flex-start}',
  '.lbl .tag{background:#c8102e;color:#fff;padding:.6mm 1.6mm;border-radius:1mm;font:700 calc(var(--s)*6.5pt)/1 var(--f-body);text-transform:uppercase;letter-spacing:.04em}',
  '.lbl .off{font:800 calc(var(--s)*13pt)/1 var(--f-display);background:#c8102e;color:#fff;border-radius:1.2mm;padding:.8mm 1.6mm}',
  '.lbl .foot{display:flex;justify-content:space-between;align-items:flex-end;gap:2mm;margin-top:1mm}',
  '.lbl .bcw{display:flex;flex-direction:column;max-width:64%;min-width:0}',
  '.lbl .foot svg{height:calc(var(--s)*9mm);width:auto;max-width:100%}',
  '.lbl .meta{font:400 calc(var(--s)*6pt)/1.2 var(--f-mono);color:#555;text-align:right}',
  '.lbl .meta .cod{font:700 calc(var(--s)*7.5pt)/1 var(--f-mono);color:#000}',
  '.lbl.plain .por .val{font-size:calc(var(--s)*32pt)}',
  '.lbl.plain .prices{margin-top:auto;margin-bottom:auto}',
  '.lbl.plain .foot{margin-top:0}',
  // Sem oferta no tamanho econômico: mais estreita (48 mm), mesmo desenho, letras ajustadas.
  '.lbl.mini{padding:1.8mm 2mm}',
  '.lbl.mini .top{gap:1.5mm}',
  '.lbl.mini .logo{height:6.5mm}',
  '.lbl.mini .name{font-size:7pt;line-height:1.12}',
  '.lbl.mini .por .rs{font-size:9pt}',
  '.lbl.mini .por .val{font-size:29pt}',
  '.lbl.mini .por .cents{font-size:14pt}',
  '.lbl.mini .foot{gap:1.5mm}',
  '.lbl.mini .bcw{max-width:60%}',
  '.lbl.mini .foot svg{height:8mm}',
  '.lbl.mini .meta{font-size:5.2pt;white-space:nowrap}',
  '.lbl.mini .meta .cod{font-size:6.8pt}',
  '.prec-sheet.termica{width:calc(80mm + 16mm)}',
  '.prec-sheet.termica .grp-h{height:' + (PAPEIS.termica.titulo - 1.5) + 'mm;font-size:12pt;flex-direction:column;align-items:flex-start;justify-content:flex-end;gap:.8mm}',
  '.prec-sheet.termica .lbl{border:none;border-bottom:1px dashed #000;border-radius:0}',
  '.prec-sheet.termica .tag,.prec-sheet.termica .off{background:#000}',
  '.prec-sheet.termica .de,.prec-sheet.termica .meta{color:#000}'
].join('\n');

function el(id){ return document.getElementById(id); }
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"]/g, function(c){ return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
function brl(v){ return v == null || isNaN(v) ? '—' : v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function avisar(msg, erro){ if(typeof showToast === 'function') showToast(msg, erro); }

var S = { base: null, baseData: '', arquivos: [], linhas: [], loja: 'todas', fora: new Set(), dataManual: '', classeEscolhida: false, manuais: [] };

// Data que vai nas folhas e nos arquivos baixados: a escolhida à mão, a das planilhas ou a de hoje (conferida na hora).
function dataAtual(){
  var info = dataDasEtiquetas(S.arquivos, dataHoje());
  return S.dataManual ? { data: S.dataManual, origem: 'escolhida à mão', aviso: info.aviso } : info;
}
function dataBr(iso){ var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? m[3] + '/' + m[2] + '/' + m[1] : ''; }

/* ---------- Recursos externos (fonte da etiqueta e código de barras) ---------- */
var estiloEtiqueta = document.createElement('style');
estiloEtiqueta.id = 'precLabelCss';
estiloEtiqueta.textContent = LABEL_CSS;
document.head.appendChild(estiloEtiqueta);
var linkFontes = document.createElement('link');
linkFontes.rel = 'stylesheet'; linkFontes.href = FONTES_URL; linkFontes.id = 'precFontes';
document.head.appendChild(linkFontes);

function carregarJsBarcode(){
  if(window.JsBarcode) return Promise.resolve();
  if(carregarJsBarcode.p) return carregarJsBarcode.p;
  carregarJsBarcode.p = new Promise(function(ok){
    var s = document.createElement('script');
    s.src = JSBARCODE_URL; s.onload = ok; s.onerror = ok;
    document.head.appendChild(s);
  });
  return carregarJsBarcode.p;
}
carregarJsBarcode().then(function(){ if(S.linhas.length) renderEtiquetas(); });

// O logo vai embutido na janela de impressão, para não depender do endereço do site.
var logoDados = '';
fetch(LOGO_URL).then(function(r){ return r.ok ? r.blob() : null; }).then(function(b){
  if(!b) return;
  var leitor = new FileReader();
  leitor.onload = function(){ logoDados = leitor.result; };
  leitor.readAsDataURL(b);
}).catch(function(){});

/* ---------- Passo 1: base ---------- */
function mostrarBase(extra){
  el('precStBase').className = 'prec-status ok';
  el('precStBase').innerHTML = '<b>' + S.base.size.toLocaleString('pt-BR') + '</b> preços · lojas ' + lojasDaBase(S.base).join(', ') +
    ' · base de <b>' + esc(S.baseData || '?') + '</b> ' + (extra || '');
  if(!S.arquivos.length) el('precStNew').textContent = 'Agora arraste as planilhas de hoje (uma por loja).';
}

function aoReceberBase(arquivos){
  var file = arquivos[0];
  if(!file) return;
  el('precStBase').className = 'prec-status';
  el('precStBase').textContent = 'Lendo ' + file.name + '…';
  file.text().then(function(texto){
    var r = lerBaseCsv(texto);
    if(!r.recs.length) throw new Error('nenhum produto no arquivo.');
    S.base = paraMapa(r.recs); S.baseData = r.data;
    mostrarBase();
    S.arquivos.forEach(function(f){ if(f.recs){ var d = detectarLoja(f.recs, S.base); f.det = d; if(d) f.loja = d.loja; } });
    renderArquivos();
    if(S.arquivos.length) recalcular();
  }).catch(function(e){ el('precStBase').textContent = 'Não consegui ler: ' + e.message; });
}

/* ---------- Passo 1: planilhas ---------- */
function lerPlanilha(file){
  if(!window.XLSX) return Promise.reject(new Error('a biblioteca de Excel não carregou. Confira a internet e recarregue a página.'));
  return file.arrayBuffer().then(function(buf){
    var wb = XLSX.read(buf, { type: 'array' });
    var ws = wb.Sheets[wb.SheetNames[0]];
    var matriz = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    return { recs: lerPlanilhaMatriz(matriz), dentro: dataNaPlanilha(matriz) };
  });
}

function aoReceberPlanilhas(arquivos){
  if(!S.base){ el('precStNew').textContent = 'Carregue a base primeiro.'; return; }
  if(typeof showOverlay === 'function') showOverlay('Lendo planilhas…');
  Promise.all(arquivos.map(function(file){
    return lerPlanilha(file).then(function(lida){
      var recs = lida.recs, det = detectarLoja(recs, S.base), pelo = lojaPeloNome(file.name);
      var data = dataDoArquivo({ dentro: lida.dentro, nome: file.name, salvo: file.lastModified });
      return { nome: file.name, recs: recs, det: det, pelo: pelo, loja: det ? det.loja : pelo, data: data };
    }).catch(function(e){ return { nome: file.name, erro: e.message, recs: [] }; });
  })).then(function(novos){
    novos.forEach(function(n){
      S.arquivos = S.arquivos.filter(function(f){ return f.nome !== n.nome; });
      S.arquivos.push(n);
    });
    S.dataManual = ''; S.fora.clear();
    renderArquivos(); recalcular();
  }).finally(function(){ if(typeof hideOverlay === 'function') hideOverlay(); });
}

function renderArquivos(){
  var st = el('precStNew'), ok = S.arquivos.some(function(f){ return !f.erro; });
  st.className = 'prec-status' + (ok ? ' ok' : '');
  if(!S.arquivos.length){ st.textContent = S.base ? 'Arraste as planilhas de hoje.' : 'Carregue a base primeiro.'; return; }
  var lojas = [''].concat(S.base ? lojasDaBase(S.base) : []);
  st.innerHTML = '<div class="prec-flist">' + S.arquivos.map(function(f, i){
    if(f.erro) return '<div class="prec-frow prec-frow-erro"><span class="fname">' + esc(f.nome) + '</span><span>Não consegui ler: ' + esc(f.erro) + '</span><button class="x" data-rm="' + i + '" type="button" aria-label="Remover">×</button></div>';
    var conflito = f.det && f.pelo && f.det.loja !== f.pelo;
    return '<div class="prec-frow' + (conflito ? ' prec-frow-aviso' : '') + '"><span class="fname">' + esc(f.nome) + '</span><span>' + f.recs.length.toLocaleString('pt-BR') + ' produtos</span>' +
      '<label>é a <select data-i="' + i + '">' + lojas.map(function(l){
        return '<option value="' + l + '"' + (l === f.loja ? ' selected' : '') + '>' + (l === '' ? 'escolha a loja' : esc(nomeLoja(l))) + '</option>';
      }).join('') + '</select></label>' +
      '<span class="muted">' + (f.det ? 'detectada pelo estoque (' + Math.round(f.det.p * 100) + '% igual)' + (conflito ? ' · o nome do arquivo diz loja ' + f.pelo : '') : 'pelo nome do arquivo: confira!') + '</span>' +
      '<button class="x" data-rm="' + i + '" type="button" aria-label="Remover">×</button></div>';
  }).join('') + '</div>';
  st.querySelectorAll('select[data-i]').forEach(function(s){
    s.onchange = function(){ S.arquivos[Number(s.dataset.i)].loja = s.value ? Number(s.value) : null; renderArquivos(); recalcular(); };
  });
  st.querySelectorAll('button[data-rm]').forEach(function(b){
    b.onclick = function(){ S.arquivos.splice(Number(b.dataset.rm), 1); renderArquivos(); recalcular(); };
  });
}

/* ---------- Passo 2: conciliação ---------- */
function filtrosAtuais(loja){
  return {
    loja: loja === undefined ? S.loja : loja, tipo: el('precTipo').value, classe: el('precClass').value,
    soEstoque: el('precEstoque').checked, minimo: el('precMin').value, busca: el('precBusca').value
  };
}

function recalcular(){
  var r = conciliar(S.arquivos, S.base);
  S.linhas = r.linhas;
  var avisoData = dataDasEtiquetas(S.arquivos, dataHoje()).aviso;
  if(avisoData) r.avisos.push(avisoData);
  el('precWarn').hidden = !r.avisos.length;
  el('precWarn').innerHTML = r.avisos.join('<br>');
  var classes = Array.from(new Set(S.linhas.map(function(x){ return x.classificacao; }).filter(Boolean))).sort();
  var atual = el('precClass').value;
  var alvo = S.classeEscolhida ? atual : (classes.indexOf('PERFUMARIA') >= 0 ? 'PERFUMARIA' : atual);
  el('precClass').innerHTML = '<option value="">Todas</option>' + classes.map(function(c){
    return '<option' + (c === alvo ? ' selected' : '') + '>' + esc(c) + '</option>';
  }).join('');
  el('precResults').hidden = !S.linhas.length;
  el('precHow').hidden = !!S.linhas.length;
  if(S.linhas.length){ renderResumo(); renderTabela(); } else { renderEtiquetas(); }
}

function renderResumo(){
  var lojas = Array.from(new Set(S.linhas.map(function(r){ return r.loja; }))).sort(function(a, b){ return a - b; });
  function card(l, titulo){
    var f = filtrosAtuais(l); f.tipo = 'all'; f.busca = '';
    var c = contar(filtrar(S.linhas, f));
    return '<button class="prec-store" type="button" data-loja="' + l + '" aria-pressed="' + (S.loja === l) + '"><div class="n">' + titulo + '</div>' +
      '<div class="prec-chips"><span class="prec-chip c-down">↓ ' + c.down + '</span><span class="prec-chip c-up">↑ ' + c.up + '</span><span class="prec-chip c-new">novo ' + c.new + '</span></div></button>';
  }
  el('precSummary').innerHTML = card('todas', 'Todas as lojas') + lojas.map(function(l){ return card(l, 'Loja ' + l); }).join('');
  el('precSummary').querySelectorAll('.prec-store').forEach(function(b){
    b.onclick = function(){ var v = b.dataset.loja; S.loja = v === 'todas' ? 'todas' : Number(v); renderResumo(); renderTabela(); };
  });
}

function renderTabela(){
  var linhas = filtrar(S.linhas, filtrosAtuais()), tb = el('precBody');
  if(!linhas.length){
    tb.innerHTML = '<tr><td colspan="9" class="empty">Nenhum produto com esses filtros.</td></tr>';
  } else {
    tb.innerHTML = linhas.slice(0, 3000).map(function(r){
      var k = chave(r.loja, r.codigo), pct = r.de ? (r.por - r.de) / r.de * 100 : null;
      return '<tr><td><input type="checkbox" data-k="' + esc(k) + '"' + (S.fora.has(k) ? '' : ' checked') + ' aria-label="Incluir na impressão"></td>' +
        '<td>' + r.loja + '</td><td class="code">' + esc(r.codigo) + '<br><small>' + esc(r.ean || '') + '</small></td>' +
        '<td class="desc">' + esc(r.descricao) + '</td><td class="num">' + brl(r.de) + '</td><td class="num"><b>' + brl(r.por) + '</b></td>' +
        '<td class="num ' + (r.tipo === 'down' ? 'c-down' : r.tipo === 'up' ? 'c-up' : '') + '">' + (pct == null ? '—' : (pct > 0 ? '+' : '') + pct.toFixed(1).replace('.', ',') + '%') + '</td>' +
        '<td class="num">' + r.estoque + '</td><td><span class="prec-pill ' + TIPOS[r.tipo][1] + '">' + TIPOS[r.tipo][0] + '</span></td></tr>';
    }).join('') + (linhas.length > 3000 ? '<tr><td colspan="9" class="empty">Mostrando 3.000 de ' + linhas.length.toLocaleString('pt-BR') + '. Use a busca ou escolha uma loja.</td></tr>' : '');
  }
  tb.querySelectorAll('input[type=checkbox]').forEach(function(c){
    c.onchange = function(){ if(c.checked) S.fora.delete(c.dataset.k); else S.fora.add(c.dataset.k); renderEtiquetas(); };
  });
  renderEtiquetas();
}

/* ---------- Passo 3: etiquetas ---------- */
// Tamanho econômico: com oferta 58 mm (3 por linha), sem oferta 48 mm (4 por linha); altura 32 mm.
var LARG_OFERTA = 58, LARG_MINI = 48;
function ehOferta(r){ return r.tipo === 'down' && r.de != null; }

function medidas(){
  var termica = el('precPapel').value === 'termica';
  var lw, lh, mista = false;
  if(termica){ lw = 72; lh = 32; }
  else if(el('precSize').value === 'mista'){ lw = LARG_OFERTA; lh = 32; mista = true; }
  else { var m = el('precSize').value.split('x').map(Number); lw = m[0]; lh = m[1]; }
  return { termica: termica, papel: termica ? 'termica' : 'a4', lw: lw, lh: lh, mista: mista, lwMini: LARG_MINI,
    escala: Math.max(0.6, Math.min(lw / 66, lh / 36, 1.35)) };
}

function htmlEtiqueta(r, i, comBarras, mini){
  var promo = ehOferta(r);
  mini = mini && !promo;
  var partes = r.por.toFixed(2).split('.');
  var off = promo ? Math.round((1 - r.por / r.de) * 100) : 0;
  var barras = comBarras ? codigoBarras(r.ean) : '';
  return '<div class="lbl ' + (promo ? '' : 'plain') + (mini ? ' mini" style="--lw:' + LARG_MINI + 'mm' : '') + '">' +
    '<div class="top"><img class="logo" src="' + LOGO_URL + '" alt="Rede Lucena"><div class="name">' + esc(nomeEtiqueta(r.descricao)) + '</div></div>' +
    '<div class="prices"><div>' + (promo ? '<div class="de">De <s>R$ ' + brl(r.de) + '</s></div>' : '') +
      '<div class="por"><span class="rs">' + (promo ? 'Por R$' : 'R$') + '</span><span class="val">' + Number(partes[0]).toLocaleString('pt-BR') + '</span><span class="cents">,' + partes[1] + '</span></div></div>' +
      (promo ? '<div class="tr"><span class="tag">Oferta</span>' + (off >= 1 ? '<div class="off">-' + off + '%</div>' : '') + '</div>' : '') + '</div>' +
    '<div class="foot"><div class="bcw">' + (barras ? '<svg data-code="' + esc(barras) + '"></svg>' : '') + '</div>' +
      '<div class="meta">' + (r.codigo ? '<span class="cod">Cód. ' + esc(r.codigo) + '</span><br>' : '') + esc(r.ean || '') + '</div></div></div>';
}

function renderEtiquetas(){
  var linhas = filtrar(S.linhas, filtrosAtuais()).filter(function(r){ return !S.fora.has(chave(r.loja, r.codigo)); });
  var md = medidas(), sheet = el('precSheet'), comBarras = el('precBarcode').checked;
  el('precWrapSize').hidden = md.termica;
  sheet.classList.toggle('termica', md.termica);
  sheet.style.setProperty('--lw', md.lw + 'mm');
  sheet.style.setProperty('--lh', md.lh + 'mm');
  sheet.style.setProperty('--s', md.escala);
  var quais = el('precQuais').value;
  if(quais === 'manuais') linhas = [];
  function poe(g, r, html){ g.html.push(html); (ehOferta(r) ? g.ofertas : g.normais).push(html); }
  var grupos = [];
  if(quais !== 'lista'){
    var manuais = S.manuais.slice().sort(function(a, b){ return (a.loja || 0) - (b.loja || 0); });
    manuais.forEach(function(r, i){
      var titulo = 'ETIQUETAS MANUAIS · ' + (r.loja ? nomeLoja(r.loja) : 'SEM LOJA');
      var g = grupos[grupos.length - 1];
      if(!g || g.titulo !== titulo){ g = { titulo: titulo, html: [], ofertas: [], normais: [] }; grupos.push(g); }
      for(var q = 0; q < r.quantidade; q++) poe(g, r, htmlEtiqueta(r, 'm' + i + '_' + q, comBarras, md.mista));
    });
  }
  var LIMITE = 1500;
  var lista = linhas.slice().sort(function(a, b){ return a.loja - b.loja || a.descricao.localeCompare(b.descricao); }).slice(0, LIMITE);
  var foraDoLimite = linhas.length - lista.length;
  lista.forEach(function(r, i){
    var g = grupos[grupos.length - 1];
    if(!g || g.loja !== r.loja){ g = { loja: r.loja, titulo: nomeLoja(r.loja), html: [], ofertas: [], normais: [] }; grupos.push(g); }
    poe(g, r, htmlEtiqueta(r, i, comBarras, md.mista));
  });
  var total = grupos.reduce(function(t, g){ return t + g.html.length; }, 0);
  el('precLblCount').textContent = foraDoLimite > 0
    ? total.toLocaleString('pt-BR') + ' de ' + (total + foraDoLimite).toLocaleString('pt-BR')
    : total.toLocaleString('pt-BR');
  el('precLimite').hidden = foraDoLimite <= 0;
  if(foraDoLimite > 0){
    el('precLimite').innerHTML = '<b>Passou do limite de ' + LIMITE.toLocaleString('pt-BR') + ' etiquetas por vez.</b> ' +
      foraDoLimite.toLocaleString('pt-BR') + ' etiqueta' + (foraDoLimite > 1 ? 's ficaram' : ' ficou') + ' de fora da folha. ' +
      'Clique em uma loja no resumo para imprimir uma de cada vez' + (el('precTipo').value === 'all' ? ', ou troque "Mostrar" para "Todos os alterados" se quer só o que mudou de preço.' : ', ou filtre por classificação.');
  }
  el('precEtiquetas').hidden = !S.linhas.length && !S.manuais.length;
  var papel = PAPEIS[md.papel];
  // No tamanho econômico, cada loja sai com as ofertas primeiro (58 mm) e depois as sem oferta (48 mm).
  var pag = paginar(grupos.map(function(g){
    return md.mista && !md.termica
      ? { titulo: g.titulo, itens: g.ofertas.concat(g.normais), partes: [{ itens: g.ofertas, lw: md.lw }, { itens: g.normais, lw: md.lwMini }] }
      : { titulo: g.titulo, itens: g.html };
  }), md.lw, md.lh, md.papel);
  var nFolhas = pag.folhas.length;
  sheet.style.setProperty('--fw', pag.largura + 'mm');
  sheet.style.setProperty('--fh', pag.altura + 'mm');
  sheet.style.setProperty('--fm', papel.margem + 'mm');
  el('precFolhas').hidden = !nFolhas;
  el('precFolhas').textContent = nFolhas.toLocaleString('pt-BR') + (nFolhas > 1 ? ' folhas ' : ' folha ') + papel.nome;
  var dt = dataAtual(), outroDia = dt.data !== dataHoje();
  el('precData').value = dataIso(dt.data);
  el('precDataOrig').textContent = dt.origem + (outroDia ? ' · não é a data de hoje' : '');
  el('precDataOrig').classList.toggle('aviso', outroDia);
  sheet.innerHTML = nFolhas ? pag.folhas.map(function(f, n){
    return '<div class="folha">' + f.blocos.map(function(b){
      return '<section class="grp"><h3 class="grp-h"><b class="grp-t">' + esc(b.titulo) + '</b><span>' + (b.continua ? 'continuação · ' : '') +
        b.total + ' etiqueta' + (b.total > 1 ? 's' : '') + '</span></h3>' +
        b.partes.map(function(pt){
          return '<div class="grid" style="grid-template-columns:repeat(' + pt.colunas + ',' + pt.lw + 'mm)">' + pt.itens.join('') + '</div>';
        }).join('') + '</section>';
    }).join('') + '<div class="folha-n">' + esc(dt.data) + '<span class="sep">·</span>' + (n + 1) + ' / ' + nFolhas + '</div></div>';
  }).join('') : '<div class="empty">Nenhuma etiqueta selecionada.</div>';
  if(comBarras && window.JsBarcode){
    sheet.querySelectorAll('svg[data-code]').forEach(function(s){
      var c = s.dataset.code;
      try{ JsBarcode(s, c, { format: eanValido(c) ? (c.length === 13 ? 'EAN13' : 'EAN8') : 'CODE128', displayValue: false, margin: 0, height: 40, width: 1.4, background: 'transparent' }); }
      catch(e){ s.remove(); }
    });
  }
  el('btnPrecPrint').disabled = !grupos.length;
}

/* ---------- Impressão e arquivos ---------- */
function imprimir(){
  renderEtiquetas(); // confere a data na hora de imprimir (a tela pode ter ficado aberta de um dia para o outro)
  var md = medidas(), sheet = el('precSheet'), papel = PAPEIS[md.papel];
  var pagina = '@page{size:' + papel.css + ';margin:' + papel.margem + 'mm}';
  var absoluto = location.href.split('#')[0].replace(/[^/]*$/, '') + LOGO_URL;
  var html = sheet.outerHTML.split('src="' + LOGO_URL + '"').join('src="' + (logoDados || absoluto) + '"');
  // Imprime pela própria tela: a folha vai para um quadro invisível, sem abrir outra guia.
  var antigo = document.getElementById('precPrintFrame');
  if(antigo) antigo.remove();
  var quadro = document.createElement('iframe');
  quadro.id = 'precPrintFrame';
  quadro.setAttribute('aria-hidden', 'true');
  quadro.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(quadro);
  var doc = quadro.contentWindow.document;
  doc.open();
  doc.write('<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Etiquetas ' + esc(dataAtual().data) + '</title>' +
    '<link rel="stylesheet" href="' + FONTES_URL + '"><style>' + LABEL_CSS + '\nbody{margin:0;background:#fff}\n' + pagina +
    '\n@media print{*{-webkit-print-color-adjust:exact;print-color-adjust:exact}.prec-sheet{padding:0;display:block}.prec-sheet.termica{width:auto}.folha{break-after:page}.folha:last-child{break-after:auto}}</style></head><body>' +
    html + '</body></html>');
  doc.close();
  var janela = quadro.contentWindow;
  var esperas = [janela.document.fonts ? janela.document.fonts.ready : null].concat(Array.from(janela.document.images).map(function(img){
    return img.complete ? null : new Promise(function(ok){ img.onload = img.onerror = ok; });
  }));
  if(typeof showOverlay === 'function') showOverlay('Preparando a impressão…');
  Promise.all(esperas).then(function(){
    setTimeout(function(){
      if(typeof hideOverlay === 'function') hideOverlay();
      janela.focus();
      janela.print();
    }, 150);
  });
}

function baixar(nome, texto){
  var blob = new Blob(['﻿' + texto], { type: 'text/csv;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = nome;
  document.body.appendChild(a); a.click();
  setTimeout(function(){ URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

function exportarLista(){
  var linhas = filtrar(S.linhas, filtrosAtuais());
  var t = ['loja;codigo;ean;produto;classificacao;de;por;variacao_pct;estoque;situacao'].concat(linhas.map(function(r){
    return [r.loja, r.codigo, r.ean, semPontoVirgula(r.descricao), semPontoVirgula(r.classificacao), precoCsv(r.de), precoCsv(r.por),
      r.de ? ((r.por - r.de) / r.de * 100).toFixed(1).replace('.', ',') : '', r.estoque, TIPOS[r.tipo][0]].join(';');
  })).join('\n');
  baixar('DE_POR_' + (S.loja === 'todas' ? 'TODAS' : 'LOJA' + S.loja) + '_' + dataIso(dataAtual().data) + '.csv', t);
}

function baixarBase(){
  if(!S.arquivos.some(function(f){ return !f.erro && f.loja; })) return;
  var nova = atualizarBase(S.base, S.arquivos);
  var data = dataAtual().data;
  baixar('BASE_PRECOS_' + dataIso(data) + '.csv', baseParaCsv(nova, data));
  S.base = nova; S.baseData = data;
  mostrarBase('(atualizada com as planilhas de hoje)');
  avisar('Base atualizada. Guarde o arquivo na pasta Bases.');
}

/* ---------- Etiqueta manual ---------- */
function procurarProduto(codigo, loja){
  codigo = String(codigo || '').trim();
  if(!codigo) return null;
  var achado = null;
  S.linhas.forEach(function(r){ if(!achado && String(r.codigo) === codigo && r.loja === loja) achado = r; });
  S.linhas.forEach(function(r){ if(!achado && String(r.codigo) === codigo) achado = r; });
  if(!achado && S.base){
    achado = S.base.get(chave(loja, codigo)) || null;
    if(!achado) S.base.forEach(function(r){ if(!achado && String(r.codigo) === codigo) achado = r; });
  }
  return achado;
}

function preencherPeloCodigo(){
  var r = procurarProduto(el('pmCodigo').value, Number(el('pmLoja').value));
  var dica = el('pmHint');
  if(!el('pmCodigo').value.trim()) return;
  if(!r){ dica.textContent = 'Código não encontrado nas planilhas carregadas. Preencha os campos à mão.'; return; }
  el('pmDesc').value = r.descricao || '';
  el('pmEan').value = r.ean || '';
  var preco = r.por != null ? r.por : r.venda;
  if(preco != null) el('pmPor').value = preco.toFixed(2).replace('.', ',');
  el('pmDe').value = r.tipo === 'down' && r.de != null ? r.de.toFixed(2).replace('.', ',') : '';
  dica.textContent = 'Preenchido a partir ' + (S.linhas.length ? 'das planilhas de hoje' : 'da base') + '. Confira antes de adicionar.';
}

function renderManuais(){
  var box = el('pmList');
  box.hidden = !S.manuais.length;
  box.innerHTML = S.manuais.length ? '<div class="pm-list-head"><b>' + S.manuais.length + ' etiqueta' + (S.manuais.length > 1 ? 's' : '') + ' manual' + (S.manuais.length > 1 ? 'is' : '') + '</b>' +
    '<button type="button" class="pm-clear" id="pmLimpar">Limpar todas</button></div>' +
    S.manuais.map(function(r, i){
      return '<div class="pm-item"><span class="pm-item-nome">' + esc(r.descricao) + '</span><span>' + (r.de != null ? '<s>R$ ' + brl(r.de) + '</s> ' : '') + '<b>R$ ' + brl(r.por) + '</b></span>' +
        '<span class="muted">' + esc(r.loja ? nomeLoja(r.loja) : '') + ' · ' + r.quantidade + 'x</span><button type="button" class="x" data-pm="' + i + '" aria-label="Remover">×</button></div>';
    }).join('') : '';
  box.querySelectorAll('button[data-pm]').forEach(function(b){
    b.onclick = function(){ S.manuais.splice(Number(b.dataset.pm), 1); renderManuais(); renderEtiquetas(); };
  });
  var limpar = el('pmLimpar');
  if(limpar) limpar.onclick = function(){ S.manuais = []; renderManuais(); renderEtiquetas(); };
}

function adicionarManual(e){
  e.preventDefault();
  var r = criarEtiquetaManual({
    codigo: el('pmCodigo').value, descricao: el('pmDesc').value, ean: el('pmEan').value,
    por: el('pmPor').value, de: el('pmDe').value, loja: el('pmLoja').value, quantidade: el('pmQtd').value
  });
  if(r.erro){ avisar(r.erro, true); el('pmHint').textContent = r.erro; return; }
  S.manuais.push(r.etiqueta);
  ['pmCodigo', 'pmDesc', 'pmEan', 'pmPor', 'pmDe'].forEach(function(id){ el(id).value = ''; });
  el('pmQtd').value = 1;
  el('pmHint').textContent = 'Etiqueta adicionada. Ela aparece no início da folha de etiquetas.';
  el('pmCodigo').focus();
  renderManuais(); renderEtiquetas();
}

/* ---------- Eventos ---------- */
function ligarArrastar(zona, input, fn){
  zona.addEventListener('click', function(){ input.click(); });
  zona.addEventListener('keydown', function(e){ if(e.key === 'Enter' || e.key === ' '){ e.preventDefault(); input.click(); } });
  input.addEventListener('change', function(){ fn(Array.from(input.files)); input.value = ''; });
  zona.addEventListener('dragover', function(e){ e.preventDefault(); zona.classList.add('drag'); });
  zona.addEventListener('dragleave', function(){ zona.classList.remove('drag'); });
  zona.addEventListener('drop', function(e){ e.preventDefault(); zona.classList.remove('drag'); fn(Array.from(e.dataTransfer.files)); });
}
ligarArrastar(el('precDropBase'), el('precFileBase'), aoReceberBase);
ligarArrastar(el('precDropNew'), el('precFileNew'), aoReceberPlanilhas);
el('precClass').addEventListener('change', function(){ S.classeEscolhida = true; });
['precTipo', 'precClass', 'precEstoque', 'precMin'].forEach(function(id){
  el(id).addEventListener('change', function(){ renderResumo(); renderTabela(); });
});
el('precBusca').addEventListener('input', renderTabela);
['precPapel', 'precSize', 'precBarcode', 'precQuais'].forEach(function(id){ el(id).addEventListener('change', renderEtiquetas); });
el('precData').addEventListener('change', function(){ S.dataManual = dataBr(el('precData').value); renderEtiquetas(); });
el('precManualForm').addEventListener('submit', adicionarManual);
el('pmCodigo').addEventListener('change', preencherPeloCodigo);
el('pmLoja').addEventListener('change', function(){ if(el('pmCodigo').value.trim()) preencherPeloCodigo(); });
el('precChkAll').addEventListener('change', function(e){
  filtrar(S.linhas, filtrosAtuais()).forEach(function(r){ var k = chave(r.loja, r.codigo); if(e.target.checked) S.fora.delete(k); else S.fora.add(k); });
  renderTabela();
});
el('btnPrecCsv').addEventListener('click', exportarLista);
el('btnPrecBase').addEventListener('click', baixarBase);
el('btnPrecPrint').addEventListener('click', imprimir);

window.__tool_destroy_precificacao = function(){
  estiloEtiqueta.remove();
  linkFontes.remove();
};

}; // end of window.__tool_init_precificacao
