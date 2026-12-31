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

// Fraldas (descrição começando com "FRA") e o absorvente geriátrico Bigfral ficam no alto da
// prateleira e ganham cartaz (28,5 × 14 cm, um por folha A4).
function ehFralda(desc){ var d = nomeEtiqueta(desc).toUpperCase(); return /^FRA\b/.test(d) || /\bBIGFRAL\b/.test(d); }
// Sai em cartaz? Na etiqueta manual dá para escolher o formato; no "auto" e na lista, só as fraldas.
function vaiEmCartaz(r, fraldasEmCartaz){
  if(r.formato === 'cartaz') return true;
  if(r.formato === 'etiqueta') return false;
  return !!fraldasEmCartaz && ehFralda(r.descricao);
}
// Nome por extenso para o cartaz: "FRA BIGFRAL MOVIMENT G/XG 16UN" → "FRALDA BIGFRAL MOVIMENT G/XG 16 UNIDADES".
function nomeCartaz(desc){
  return nomeEtiqueta(desc).toUpperCase().replace(/\s+/g, ' ')
    .replace(/^FRA\b/, 'FRALDA').replace(/^ABS\b/, 'ABSORVENTE').replace(/\bROUP\b/, 'ROUPINHA')
    .replace(/([A-Z])(\d+)\s*UN$/, '$1 $2UN').replace(/(\d+)\s*UN$/, '$1 UNIDADES');
}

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
    de: de, por: por, tipo: de != null ? 'down' : 'eq',
    formato: d.formato === 'cartaz' || d.formato === 'etiqueta' ? d.formato : 'auto'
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

// Divide as etiquetas em folhas, do jeito que vão sair na impressora. grupos: [{ titulo, itens }].
// Cada folha começa com o nome da loja (repetido quando ela continua da folha anterior); a loja
// seguinte começa na mesma folha só se couberem o nome e pelo menos uma linha de etiquetas.
function paginar(grupos, lw, lh, papel){
  var p = PAPEIS[papel] || PAPEIS.a4;
  var largura = p.largura - 2 * p.margem, altura = p.altura - 2 * p.margem - FOLGA, util = altura - RODAPE;
  var colunas = Math.max(1, Math.floor((largura + VAO) / (lw + VAO)));
  function linhasQueCabem(usado){ return Math.max(1, Math.floor((util - usado + VAO) / (lh + VAO))); }
  var folhas = [], folha = null, usado = 0;
  grupos.forEach(function(g){
    var i = 0;
    while(i < g.itens.length){
      var antes = folha ? ENTRE_GRUPOS : 0;
      if(!folha || usado + antes + p.titulo + lh > util){ folha = { blocos: [] }; folhas.push(folha); usado = 0; antes = 0; }
      usado += antes + p.titulo;
      var n = Math.min(linhasQueCabem(usado) * colunas, g.itens.length - i);
      folha.blocos.push({ titulo: g.titulo, total: g.itens.length, continua: i > 0, itens: g.itens.slice(i, i + n) });
      var linhas = Math.ceil(n / colunas);
      usado += linhas * lh + (linhas - 1) * VAO;
      i += n;
      if(i < g.itens.length) folha = null;
    }
  });
  return { folhas: folhas, colunas: colunas, porFolha: colunas * linhasQueCabem(p.titulo), largura: largura, altura: altura };
}

// Consulta por código de barras: acha o produto nas planilhas de hoje (S.linhas) e, se não houver,
// na base. Aceita o EAN (com ou sem zeros à esquerda) ou o código interno do Infarma.
function normEan(c){ return String(c == null ? '' : c).replace(/\D/g, '').replace(/^0+/, ''); }
function consultarCodigo(lido, linhas, base){
  var alvo = normEan(lido), bruto = String(lido == null ? '' : lido).trim();
  if(!alvo && !bruto) return null;
  function bate(r){ return (alvo.length >= 8 && normEan(r.ean) === alvo) || String(r.codigo) === bruto; }
  var porLoja = {}, produto = null;
  (linhas || []).forEach(function(r){
    if(!bate(r)) return;
    produto = produto || r;
    porLoja[r.loja] = { loja: r.loja, preco: r.por, estoque: r.estoque, tipo: r.tipo, de: r.tipo === 'down' ? r.de : null, fonte: 'hoje' };
  });
  if(base) base.forEach(function(r){
    if(!bate(r)) return;
    produto = produto || r;
    if(!porLoja[r.loja]) porLoja[r.loja] = { loja: r.loja, preco: r.venda, estoque: r.estoque, tipo: null, de: null, fonte: 'base' };
  });
  if(!produto) return null;
  return {
    codigo: String(produto.codigo), ean: produto.ean || (alvo.length >= 8 ? alvo : ''), descricao: produto.descricao,
    classificacao: produto.classificacao || '',
    lojas: Object.keys(porLoja).map(function(k){ return porLoja[k]; }).sort(function(a, b){ return a.loja - b.loja; })
  };
}

/* ======================== INTERFACE ======================== */

var LOGO_URL = 'ferramentas/precificacao/logo_etiqueta.png';
var LOGO_CARTAZ_URL = 'ferramentas/precificacao/logo_cartaz.png'; // mesma logo, em tamanho maior
var FONTES_URL = 'https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@700;800&family=Inter:wght@500;700&family=JetBrains+Mono:wght@400;600&family=Poppins:wght@600;800;900&display=swap';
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
  // Tamanho econômico (48 mm): mesmo desenho, letras ajustadas à largura; o nome comprido encolhe em ajustarNomes().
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
  '.lbl.mini.promo .prices{gap:1mm}',
  '.lbl.mini.promo .de{font-size:6.3pt}',
  '.lbl.mini.promo .por{gap:.5mm}',
  '.lbl.mini.promo .por .rs{font-size:7.5pt;margin-top:.8mm}',
  '.lbl.mini.promo .por .val{font-size:25pt}',
  '.lbl.mini.promo .por .cents{font-size:12.5pt}',
  '.lbl.mini.promo .tr{gap:.6mm}',
  '.lbl.mini.promo .tag{font-size:5.2pt;padding:.5mm 1.2mm}',
  '.lbl.mini.promo .off{font-size:11pt;padding:.6mm 1.2mm}',
  '.lbl.mini.promo .foot{margin-top:.6mm}',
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

// Cartaz de fralda (modelo "Diagonal"): uma folha A4 deitada por produto.
var CARTAZ_CSS = [
  '.cz-folha{width:297mm;height:210mm;padding:6mm;background:#fff;position:relative;overflow:hidden;break-after:page;font-family:Poppins,Arial,sans-serif;color:#141414;-webkit-print-color-adjust:exact;print-color-adjust:exact}',
  '.cz-folha:last-child{break-after:auto}',
  // Arte com 28,5 × 14 cm no alto da folha; o que sobra embaixo é cortado.
  '.cz{position:relative;width:100%;height:140mm;border-radius:9mm;overflow:hidden;background:#FFD400}',
  '.cz-verm{position:absolute;inset:0;background:linear-gradient(160deg,#dc1a36,#a50c23);clip-path:polygon(0 0,50% 0,38% 100%,0 100%)}',
  '.cz-friso{position:absolute;inset:0;background:#fff;clip-path:polygon(50% 0,52% 0,40% 100%,38% 100%)}',
  '.cz-esq{position:absolute;left:12mm;top:9mm;width:106mm;color:#fff}',
  '.cz-topo{display:flex;align-items:center;gap:6mm}',
  '.cz-logo{display:block;width:42mm;height:auto;filter:drop-shadow(0 0 .8mm #fff) drop-shadow(0 .7mm 1.1mm rgba(0,0,0,.3))}',
  '.cz-kicker{font:800 17pt/1.2 Poppins,Arial,sans-serif;letter-spacing:.16em;text-transform:uppercase;color:#FFD400}',
  '.cz-nome{font:900 36pt/1.02 Poppins,Arial,sans-serif;text-transform:uppercase;margin-top:6mm;max-height:69mm;overflow:hidden}',
  '.cz-dir{position:absolute;left:143.5mm;right:3mm;top:0;bottom:0;display:flex;flex-direction:column;justify-content:center;align-items:flex-start}',
  '.cz-de{background:#141414;color:#fff;font:600 26pt/1 Poppins,Arial,sans-serif;padding:3mm 6mm;border-radius:3mm;margin-bottom:6mm}',
  '.cz-de s{text-decoration-thickness:3px}',
  '.cz-por{font:900 27pt/1 Poppins,Arial,sans-serif;text-transform:uppercase;margin-bottom:5mm;letter-spacing:.04em}',
  '.cz-preco{display:flex;align-items:flex-start;font-family:Poppins,Arial,sans-serif;font-weight:900;line-height:.78;letter-spacing:-.03em}',
  '.cz-preco .rs{font-size:44pt;margin:9mm 2mm 0 0}',
  '.cz-preco .val{font-size:172pt}',
  '.cz-preco .cents{font-size:67pt;margin:8mm 0 0 1.5mm}',
  '.cz-preco.longo .val{font-size:118pt}',
  '.cz-preco.longo .cents{font-size:48pt}',
  '.cz-off{position:absolute;right:9mm;top:9mm;width:46mm;height:46mm;border-radius:50%;background:#C8102E;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;font:900 35pt/.9 Poppins,Arial,sans-serif;transform:rotate(-9deg);box-shadow:0 0 0 1.8mm #FFD400,0 0 0 2.4mm #C8102E}',
  '.cz-off small{font:800 10pt/1 Poppins,Arial,sans-serif;letter-spacing:.12em;margin-top:2mm}',
  '.cz-rod{position:absolute;left:12mm;bottom:6mm;width:92mm;color:#fff;opacity:.9;font:600 10.5pt/1.25 Poppins,Arial,sans-serif}'
].join('\n');

/* ---------- Recursos externos (fonte da etiqueta e código de barras) ---------- */
var estiloEtiqueta = document.createElement('style');
estiloEtiqueta.id = 'precLabelCss';
estiloEtiqueta.textContent = LABEL_CSS + '\n' + CARTAZ_CSS;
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
// Tamanho econômico: todas as etiquetas com 48 × 32 mm (4 por linha, 32 por folha).
var ECONOMICA = { lw: 48, lh: 32 };

function medidas(){
  var termica = el('precPapel').value === 'termica';
  var lw, lh, mini = false;
  if(termica){ lw = 72; lh = 32; }
  else if(el('precSize').value === 'economica'){ lw = ECONOMICA.lw; lh = ECONOMICA.lh; mini = true; }
  else { var m = el('precSize').value.split('x').map(Number); lw = m[0]; lh = m[1]; }
  return { termica: termica, papel: termica ? 'termica' : 'a4', lw: lw, lh: lh, mini: mini,
    escala: Math.max(0.6, Math.min(lw / 66, lh / 36, 1.35)) };
}

function htmlEtiqueta(r, i, comBarras, mini){
  var promo = r.tipo === 'down' && r.de != null;
  var partes = r.por.toFixed(2).split('.');
  var off = promo ? Math.round((1 - r.por / r.de) * 100) : 0;
  var barras = comBarras ? codigoBarras(r.ean) : '';
  return '<div class="lbl ' + (promo ? 'promo' : 'plain') + (mini ? ' mini' : '') + '">' +
    '<div class="top"><img class="logo" src="' + LOGO_URL + '" alt="Rede Lucena"><div class="name">' + esc(nomeEtiqueta(r.descricao)) + '</div></div>' +
    '<div class="prices"><div>' + (promo ? '<div class="de">De <s>R$ ' + brl(r.de) + '</s></div>' : '') +
      '<div class="por"><span class="rs">' + (promo ? 'Por R$' : 'R$') + '</span><span class="val">' + Number(partes[0]).toLocaleString('pt-BR') + '</span><span class="cents">,' + partes[1] + '</span></div></div>' +
      (promo ? '<div class="tr"><span class="tag">Oferta</span>' + (off >= 1 ? '<div class="off">-' + off + '%</div>' : '') + '</div>' : '') + '</div>' +
    '<div class="foot"><div class="bcw">' + (barras ? '<svg data-code="' + esc(barras) + '"></svg>' : '') + '</div>' +
      '<div class="meta">' + (r.codigo ? '<span class="cod">Cód. ' + esc(r.codigo) + '</span><br>' : '') + esc(r.ean || '') + '</div></div></div>';
}

function htmlCartaz(r){
  var promo = r.tipo === 'down' && r.de != null;
  var partes = r.por.toFixed(2).split('.'), reais = Number(partes[0]).toLocaleString('pt-BR');
  var off = promo ? Math.round((1 - r.por / r.de) * 100) : 0;
  return '<div class="cz-folha"><div class="cz ' + (promo ? 'promo' : 'normal') + '"><div class="cz-verm"></div><div class="cz-friso"></div>' +
    '<div class="cz-esq"><div class="cz-topo"><img class="cz-logo" src="' + LOGO_CARTAZ_URL + '" alt="Rede Lucena"><div class="cz-kicker">' + (promo ? 'Oferta<br>especial' : 'Confira') + '</div></div>' +
      '<div class="cz-nome">' + esc(nomeCartaz(r.descricao)) + '</div></div>' +
    '<div class="cz-dir">' + (promo ? '<div class="cz-de">De <s>R$ ' + brl(r.de) + '</s></div>' : '') + '<div class="cz-por">Por apenas</div>' +
      '<div class="cz-preco' + (reais.length > 2 ? ' longo' : '') + '"><span class="rs">R$</span><span class="val">' + reais + '</span><span class="cents">,' + partes[1] + '</span></div></div>' +
    (promo && off >= 1 ? '<div class="cz-off">-' + off + '%<small>DESCONTO</small></div>' : '') +
    '<div class="cz-rod">' + (r.loja ? esc(nomeLoja(r.loja)) + ' · ' : '') + (promo ? 'Oferta válida enquanto durarem os estoques' : 'Rede Lucena') + '</div>' +
  '</div></div>';
}

// Cartazes de fralda: um por produto da lista (com os filtros da tela) e das etiquetas manuais.
function renderCartazes(linhas, sheet){
  var itens = [];
  S.manuais.forEach(function(r){ if(vaiEmCartaz(r, true)) for(var q = 0; q < r.quantidade; q++) itens.push(r); });
  linhas.slice().sort(function(a, b){ return a.loja - b.loja || a.descricao.localeCompare(b.descricao); })
    .forEach(function(r){ if(ehFralda(r.descricao)) itens.push(r); });
  el('precLblCount').textContent = itens.length.toLocaleString('pt-BR');
  el('precLimite').hidden = true;
  el('precEtiquetas').hidden = !S.linhas.length && !S.manuais.length;
  el('precFolhas').hidden = !itens.length;
  el('precFolhas').textContent = itens.length.toLocaleString('pt-BR') + (itens.length > 1 ? ' folhas' : ' folha') + ' A4 deitada' + (itens.length > 1 ? 's' : '');
  sheet.innerHTML = itens.length ? itens.map(htmlCartaz).join('')
    : '<div class="empty">Nenhum cartaz para imprimir. Confira os filtros (Mostrar, Classificação e loja) ou faça uma etiqueta manual com o formato Cartaz A4.</div>';
  ajustarCartazes(sheet);
  if(document.fonts && document.fonts.ready) document.fonts.ready.then(function(){ ajustarCartazes(sheet); });
  el('btnPrecPrint').disabled = !itens.length;
}

// Nome comprido no cartaz diminui a letra até caber (de 36 até 22 pt).
function ajustarCartazes(sheet){
  sheet.querySelectorAll('.cz-nome').forEach(function(n){
    n.style.fontSize = '';
    // Na tela o cartaz aparece reduzido (zoom); a altura-limite acompanha essa redução.
    var css = getComputedStyle(n), t = 36, limite = (parseFloat(css.maxHeight) || 0) * (n.offsetWidth / parseFloat(css.width) || 0);
    if(!limite) return; // fora da tela (seção escondida): ajusta de novo quando as fontes carregarem
    while(n.scrollHeight > limite + 1 && t > 22){ t -= 1; n.style.fontSize = t + 'pt'; }
  });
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
  sheet.classList.toggle('cartazes', quais === 'fraldas');
  if(quais === 'fraldas'){ renderCartazes(linhas, sheet); return; }
  if(quais === 'manuais') linhas = [];
  // Fraldas viram cartaz sozinhas (no papel A4); o resto sai como etiqueta normal.
  var autoCartaz = !md.termica && el('precFraldaCartaz').checked, cartazItens = [];
  if(autoCartaz){
    linhas = linhas.filter(function(r){ if(ehFralda(r.descricao)){ cartazItens.push(r); return false; } return true; });
  }
  var grupos = [];
  if(quais !== 'lista'){
    var manuais = S.manuais.slice().sort(function(a, b){ return (a.loja || 0) - (b.loja || 0); });
    manuais.forEach(function(r, i){
      if(!md.termica && vaiEmCartaz(r, autoCartaz)){ for(var k = 0; k < r.quantidade; k++) cartazItens.unshift(r); return; }
      var titulo = 'ETIQUETAS MANUAIS · ' + (r.loja ? nomeLoja(r.loja) : 'SEM LOJA');
      var g = grupos[grupos.length - 1];
      if(!g || g.titulo !== titulo){ g = { titulo: titulo, html: [] }; grupos.push(g); }
      for(var q = 0; q < r.quantidade; q++) g.html.push(htmlEtiqueta(r, 'm' + i + '_' + q, comBarras, md.mini));
    });
  }
  var LIMITE = 1500;
  var lista = linhas.slice().sort(function(a, b){ return a.loja - b.loja || a.descricao.localeCompare(b.descricao); }).slice(0, LIMITE);
  var foraDoLimite = linhas.length - lista.length;
  lista.forEach(function(r, i){
    var g = grupos[grupos.length - 1];
    if(!g || g.loja !== r.loja){ g = { loja: r.loja, titulo: nomeLoja(r.loja), html: [] }; grupos.push(g); }
    g.html.push(htmlEtiqueta(r, i, comBarras, md.mini));
  });
  cartazItens.sort(function(a, b){ return (a.loja || 0) - (b.loja || 0) || a.descricao.localeCompare(b.descricao); });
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
  var pag = paginar(grupos.map(function(g){ return { titulo: g.titulo, itens: g.html }; }), md.lw, md.lh, md.papel);
  var nFolhas = pag.folhas.length;
  sheet.style.setProperty('--fw', pag.largura + 'mm');
  sheet.style.setProperty('--fh', pag.altura + 'mm');
  sheet.style.setProperty('--fm', papel.margem + 'mm');
  var nCartaz = cartazItens.length;
  el('precFolhas').hidden = !nFolhas && !nCartaz;
  el('precFolhas').textContent = [
    nFolhas ? nFolhas.toLocaleString('pt-BR') + (nFolhas > 1 ? ' folhas ' : ' folha ') + papel.nome : '',
    nCartaz ? nCartaz.toLocaleString('pt-BR') + (nCartaz > 1 ? ' cartazes' : ' cartaz') + ' A4' : ''
  ].filter(Boolean).join(' + ');
  var dt = dataAtual(), outroDia = dt.data !== dataHoje();
  el('precData').value = dataIso(dt.data);
  el('precDataOrig').textContent = dt.origem + (outroDia ? ' · não é a data de hoje' : '');
  el('precDataOrig').classList.toggle('aviso', outroDia);
  sheet.innerHTML = nFolhas ? pag.folhas.map(function(f, n){
    return '<div class="folha">' + f.blocos.map(function(b){
      return '<section class="grp"><h3 class="grp-h"><b class="grp-t">' + esc(b.titulo) + '</b><span>' + (b.continua ? 'continuação · ' : '') +
        b.total + ' etiqueta' + (b.total > 1 ? 's' : '') + '</span></h3>' +
        '<div class="grid" style="grid-template-columns:repeat(' + pag.colunas + ',' + md.lw + 'mm)">' + b.itens.join('') + '</div></section>';
    }).join('') + '<div class="folha-n">' + esc(dt.data) + '<span class="sep">·</span>' + (n + 1) + ' / ' + nFolhas + '</div></div>';
  }).join('') + cartazItens.map(htmlCartaz).join('') : (nCartaz ? cartazItens.map(htmlCartaz).join('') : '<div class="empty">Nenhuma etiqueta selecionada.</div>');
  ajustarNomes(sheet);
  if(nCartaz){
    ajustarCartazes(sheet);
    if(document.fonts && document.fonts.ready) document.fonts.ready.then(function(){ ajustarCartazes(sheet); });
  }
  if(document.fonts && document.fonts.ready) document.fonts.ready.then(function(){ ajustarNomes(sheet); });
  if(comBarras && window.JsBarcode){
    sheet.querySelectorAll('svg[data-code]').forEach(function(s){
      var c = s.dataset.code;
      try{ JsBarcode(s, c, { format: eanValido(c) ? (c.length === 13 ? 'EAN13' : 'EAN8') : 'CODE128', displayValue: false, margin: 0, height: 40, width: 1.4, background: 'transparent' }); }
      catch(e){ s.remove(); }
    });
  }
  el('btnPrecPrint').disabled = !grupos.length && !nCartaz;
}

// Na etiqueta de 48 mm, o nome que não cabe em 2 linhas diminui a letra aos poucos (até 5,4 pt),
// para não cortar o fim, que costuma ser o tamanho do produto (80G, 500ML).
function ajustarNomes(sheet){
  sheet.querySelectorAll('.lbl.mini .name').forEach(function(n){
    n.style.fontSize = '';
    var t = 7;
    while(n.scrollHeight > n.clientHeight + 1 && t > 5.4){ t -= 0.3; n.style.fontSize = t.toFixed(1) + 'pt'; }
  });
}

/* ---------- Impressão e arquivos ---------- */
function imprimir(){
  renderEtiquetas(); // confere a data na hora de imprimir (a tela pode ter ficado aberta de um dia para o outro)
  var md = medidas(), sheet = el('precSheet'), papel = PAPEIS[md.papel];
  var cartazes = sheet.classList.contains('cartazes');
  var pagina = (cartazes ? '@page{size:A4 landscape;margin:0}' : '@page{size:' + papel.css + ';margin:' + papel.margem + 'mm}') +
    // Cartaz de fralda junto com as etiquetas: a folha continua em pé e a arte sai girada 90°. Misturar
    // folha em pé e deitada na mesma impressão faz o navegador esticar o cartaz ao mandar para a impressora.
    (cartazes ? '' : '\n@page cartaz{size:A4;margin:0}\n.cz-folha{page:cartaz;width:210mm;height:296mm;padding:0}' +
      // A arte (285 mm) sobra para a esquerda da folha antes de girar: sobrando para a direita, o navegador encolhe tudo.
      '\n.cz{position:absolute;left:-81mm;top:6mm;width:285mm;transform:translate(14.5mm,72.5mm) rotate(90deg)}');
  var pasta = location.href.split('#')[0].replace(/[^/]*$/, ''), absoluto = pasta + LOGO_URL;
  var html = sheet.outerHTML.split('src="' + LOGO_URL + '"').join('src="' + (logoDados || absoluto) + '"')
    .split('src="' + LOGO_CARTAZ_URL + '"').join('src="' + pasta + LOGO_CARTAZ_URL + '"');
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
  doc.write('<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>' + (cartazes ? 'Cartazes de fralda ' : 'Etiquetas ') + esc(dataAtual().data) + '</title>' +
    '<link rel="stylesheet" href="' + FONTES_URL + '"><style>' + LABEL_CSS + '\n' + CARTAZ_CSS + '\nbody{margin:0;background:#fff}\n' + pagina +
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
  box.innerHTML = S.manuais.length ? '<div class="pm-list-head"><b>' + S.manuais.length + ' etiqueta' + (S.manuais.length > 1 ? 's' : '') + (S.manuais.length > 1 ? ' manuais' : ' manual') + '</b>' +
    '<button type="button" class="pm-clear" id="pmLimpar">Limpar todas</button></div>' +
    S.manuais.map(function(r, i){
      return '<div class="pm-item"><span class="pm-item-nome">' + esc(r.descricao) + '</span><span>' + (r.de != null ? '<s>R$ ' + brl(r.de) + '</s> ' : '') + '<b>R$ ' + brl(r.por) + '</b></span>' +
        '<span class="muted">' + esc(r.loja ? nomeLoja(r.loja) : '') + ' · ' + r.quantidade + 'x</span>' +
        '<select class="pm-formato" data-pmf="' + i + '" aria-label="Formato de ' + esc(r.descricao) + '">' +
          (vaiEmCartaz(r, el('precFraldaCartaz').checked) ? '<option value="etiqueta">Etiqueta</option><option value="cartaz" selected>Cartaz A4</option>'
            : '<option value="etiqueta" selected>Etiqueta</option><option value="cartaz">Cartaz A4</option>') +
        '</select><button type="button" class="x" data-pm="' + i + '" aria-label="Remover">×</button></div>';
    }).join('') : '';
  box.querySelectorAll('button[data-pm]').forEach(function(b){
    b.onclick = function(){ S.manuais.splice(Number(b.dataset.pm), 1); renderManuais(); renderEtiquetas(); };
  });
  box.querySelectorAll('select[data-pmf]').forEach(function(sel){
    sel.onchange = function(){ S.manuais[Number(sel.dataset.pmf)].formato = sel.value; renderEtiquetas(); };
  });
  var limpar = el('pmLimpar');
  if(limpar) limpar.onclick = function(){ S.manuais = []; renderManuais(); renderEtiquetas(); };
}

function adicionarManual(e){
  e.preventDefault();
  var r = criarEtiquetaManual({
    codigo: el('pmCodigo').value, descricao: el('pmDesc').value, ean: el('pmEan').value,
    por: el('pmPor').value, de: el('pmDe').value, loja: el('pmLoja').value, quantidade: el('pmQtd').value,
    formato: el('pmFormato').value
  });
  if(r.erro){ avisar(r.erro, true); el('pmHint').textContent = r.erro; return; }
  S.manuais.push(r.etiqueta);
  ['pmCodigo', 'pmDesc', 'pmEan', 'pmPor', 'pmDe'].forEach(function(id){ el(id).value = ''; });
  el('pmQtd').value = 1; el('pmFormato').value = 'auto';
  el('pmHint').textContent = vaiEmCartaz(r.etiqueta, el('precFraldaCartaz').checked)
    ? 'Cartaz adicionado. Ele aparece depois das folhas de etiquetas.' : 'Etiqueta adicionada. Ela aparece no início da folha de etiquetas.';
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
['precPapel', 'precSize', 'precBarcode', 'precQuais', 'precFraldaCartaz'].forEach(function(id){ el(id).addEventListener('change', renderEtiquetas); });
el('precFraldaCartaz').addEventListener('change', renderManuais);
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

/* ---------- Consultar produto pelo código de barras (leitor USB ou câmera) ---------- */
var ZXING_URL = 'https://cdn.jsdelivr.net/npm/@zxing/browser@0.1.5/umd/zxing-browser.min.js';
var SCAN = { modo: 'usb', parar: null, fotos: new Map() };
function scanModoInicial(){
  try{ var m = localStorage.getItem('precScanModo'); if(m === 'usb' || m === 'camera') return m; }catch(e){}
  return ('ontouchstart' in window && navigator.mediaDevices) ? 'camera' : 'usb';
}
function abrirScan(){
  el('precScan').hidden = false;
  document.body.classList.add('prec-scan-aberto');
  scanModo(scanModoInicial());
}
function fecharScan(){
  pararCamera();
  el('precScan').hidden = true;
  document.body.classList.remove('prec-scan-aberto');
}
function scanModo(m){
  SCAN.modo = m;
  try{ localStorage.setItem('precScanModo', m); }catch(e){}
  el('scanBtnUsb').classList.toggle('on', m === 'usb');
  el('scanBtnCam').classList.toggle('on', m === 'camera');
  el('scanUsb').hidden = m !== 'usb';
  el('scanCam').hidden = m !== 'camera';
  if(m === 'usb'){ pararCamera(); setTimeout(function(){ el('scanInput').focus(); el('scanInput').select(); }, 30); }
  else iniciarCamera();
}
function pararCamera(){
  if(SCAN.parar){ try{ SCAN.parar(); }catch(e){} SCAN.parar = null; }
  var v = el('scanVideo');
  if(v && v.srcObject){ v.srcObject.getTracks().forEach(function(t){ t.stop(); }); v.srcObject = null; }
}
function carregarZxing(){
  if(window.ZXingBrowser) return Promise.resolve();
  if(carregarZxing.p) return carregarZxing.p;
  carregarZxing.p = new Promise(function(ok, falha){
    var s = document.createElement('script');
    s.src = ZXING_URL; s.onload = ok; s.onerror = function(){ carregarZxing.p = null; falha(new Error('sem internet para carregar o leitor')); };
    document.head.appendChild(s);
  });
  return carregarZxing.p;
}
// Leitor de código: o nativo do navegador (Chrome no Android) ou a biblioteca ZXing (iPhone e os demais),
// só para os formatos de produto e com "tentar com mais esforço" ligado.
function escolherLeitor(){
  var nativo = 'BarcodeDetector' in window && window.BarcodeDetector.getSupportedFormats
    ? window.BarcodeDetector.getSupportedFormats().then(function(f){
        return f.indexOf('ean_13') >= 0 ? new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'code_128'] }) : null;
      }).catch(function(){ return null; })
    : Promise.resolve(null);
  return nativo.then(function(det){
    if(det) return function(c){ return det.detect(c).then(function(r){ return r.length ? r[0].rawValue : null; }).catch(function(){ return null; }); };
    return carregarZxing().then(function(){
      var Z = window.ZXingBrowser, F = Z.BarcodeFormat;
      var dicas = new Map([[2, [F.EAN_13, F.EAN_8, F.UPC_A, F.CODE_128]], [3, true]]); // 2 = formatos, 3 = mais esforço
      var leitor = new Z.BrowserMultiFormatReader(dicas);
      return function(c){ try{ return Promise.resolve(leitor.decodeFromCanvas(c).getText()); }catch(e){ return Promise.resolve(null); } };
    });
  });
}
function iniciarCamera(){
  pararCamera();
  var st = el('scanCamSt'), video = el('scanVideo');
  if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
    st.textContent = 'Este navegador não libera a câmera. Use o leitor USB ou digite o Cód. da etiqueta.'; return;
  }
  st.textContent = 'Abrindo a câmera…';
  var vivo = true, t = null, tela = document.createElement('canvas'), g = tela.getContext('2d', { willReadFrequently: true });
  SCAN.parar = function(){ vivo = false; clearTimeout(t); };
  var lido = function(texto){ if(!vivo) return; pararCamera(); if(navigator.vibrate) navigator.vibrate(80); st.textContent = 'Código lido: ' + texto; consultarScan(texto); };
  var restricoes = { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false };
  Promise.all([navigator.mediaDevices.getUserMedia(restricoes), escolherLeitor()]).then(function(res){
    var stream = res[0], ler = res[1];
    if(!vivo){ stream.getTracks().forEach(function(tr){ tr.stop(); }); return; }
    video.srcObject = stream; video.setAttribute('playsinline', ''); var tocar = video.play(); if(tocar && tocar.catch) tocar.catch(function(){});
    // Foco contínuo e um pouco de zoom, quando o celular deixa (ajuda com o código pequeno da etiqueta).
    try{
      var trilha = stream.getVideoTracks()[0], cap = trilha.getCapabilities ? trilha.getCapabilities() : {}, adv = [];
      if(cap.focusMode && cap.focusMode.indexOf('continuous') >= 0) adv.push({ focusMode: 'continuous' });
      if(cap.zoom && cap.zoom.max >= 1.6) adv.push({ zoom: 1.6 });
      if(adv.length) trilha.applyConstraints({ advanced: adv }).catch(function(){});
    }catch(e){}
    st.textContent = 'Deixe o código de barras dentro da moldura, a uns 10 a 15 cm, com boa luz.';
    var volta = 0;
    (function olhar(){
      if(!vivo) return;
      var vw = video.videoWidth, vh = video.videoHeight;
      if(!vw || video.readyState < 2){ t = setTimeout(olhar, 200); return; }
      // Recorta a área da moldura (com folga) do quadro da câmera e amplia; a cada 4 voltas, tenta o quadro inteiro.
      var dw = video.clientWidth || vw, dh = video.clientHeight || vh, k = Math.max(dw / vw, dh / vh);
      var visW = dw / k, visH = dh / k, x0 = (vw - visW) / 2, y0 = (vh - visH) / 2;
      var sx = x0 + visW * 0.05, sy = y0 + visH * 0.26, sw = visW * 0.9, sh = visH * 0.48;
      if(++volta % 4 === 0){ sx = 0; sy = 0; sw = vw; sh = vh; }
      var esc = Math.min(2.5, Math.max(1, 1400 / sw));
      tela.width = Math.round(sw * esc); tela.height = Math.round(sh * esc);
      g.imageSmoothingEnabled = true;
      g.drawImage(video, sx, sy, sw, sh, 0, 0, tela.width, tela.height);
      ler(tela).then(function(txt){ if(txt) lido(txt); else if(vivo) t = setTimeout(olhar, 120); });
    })();
  }).catch(function(e){
    SCAN.parar = null;
    st.textContent = /Permission|NotAllowed/i.test(e && (e.name + e.message)) ? 'A câmera foi bloqueada. Libere o acesso à câmera nas permissões do site e toque em "Câmera do celular" de novo.'
      : 'Não deu para abrir a câmera (' + (e && e.message || e) + '). Use o leitor USB ou digite o Cód. da etiqueta.';
  });
}
function consultarScan(texto){
  texto = String(texto || '').trim();
  if(!texto) return;
  var r = consultarCodigo(texto, S.linhas, S.base), box = el('scanRes');
  var ean = r && r.ean ? normEan(r.ean) : (normEan(texto).length >= 8 ? normEan(texto) : '');
  var temDados = S.linhas.length || (S.base && S.base.size);
  var h = '<div class="scan-foto" id="scanFoto"><span class="muted">Procurando a foto…</span></div><div class="scan-info">';
  if(r){
    h += '<h4>' + esc(nomeEtiqueta(r.descricao)) + '</h4><div class="scan-ids">Cód. <b>' + esc(r.codigo) + '</b>' + (r.ean ? ' · EAN ' + esc(r.ean) : '') +
      (r.classificacao ? ' · ' + esc(r.classificacao) : '') + '</div>' +
      '<table class="scan-lojas"><thead><tr><th>Loja</th><th>Preço</th><th>Estoque</th></tr></thead><tbody>' +
      r.lojas.map(function(l){
        var sit = l.tipo && TIPOS[l.tipo] && l.tipo !== 'eq' ? ' <span class="pill ' + TIPOS[l.tipo][1] + '">' + TIPOS[l.tipo][0] + '</span>' : '';
        return '<tr><td>' + esc(nomeLoja(l.loja)) + '</td><td>' + (l.de != null ? '<s>' + brl(l.de) + '</s> ' : '') + '<b>R$ ' + brl(l.preco) + '</b>' + sit +
          '</td><td>' + (l.estoque || 0).toLocaleString('pt-BR') + (l.fonte === 'base' ? ' <small class="muted">(base)</small>' : '') + '</td></tr>';
      }).join('') + '</tbody></table>' +
      '<div class="scan-acoes"><button type="button" class="btn btn-primary prec-btn-sm" id="scanEtq">Fazer etiqueta manual</button>';
  } else {
    h += '<h4>' + (temDados ? 'Produto não encontrado nos arquivos carregados' : 'Nenhum arquivo carregado') + '</h4><div class="scan-ids">Código lido: <b>' + esc(texto) + '</b></div>' +
      '<p class="muted">' + (temDados ? 'Confira se o produto tem estoque em alguma loja (a planilha só traz o que tem saldo).' : 'Carregue a base ou as planilhas do dia para ver preço e estoque das lojas. A foto aparece mesmo assim.') + '</p><div class="scan-acoes">';
  }
  if(ean) h += '<a class="btn btn-ghost prec-btn-sm" target="_blank" rel="noopener" href="https://www.google.com/search?tbm=isch&q=' + encodeURIComponent(ean) + '">Google Imagens</a>' +
    '<a class="btn btn-ghost prec-btn-sm" target="_blank" rel="noopener" href="https://cosmos.bluesoft.com.br/produtos/' + encodeURIComponent(ean) + '">Ver na Cosmos</a>';
  h += '</div></div>';
  box.innerHTML = h; box.hidden = false;
  if(r) el('scanEtq').addEventListener('click', function(){
    var loja = r.lojas.length === 1 ? r.lojas[0].loja : (S.loja !== 'todas' ? Number(S.loja) : (r.lojas[0] && r.lojas[0].loja));
    fecharScan();
    if(loja && el('pmLoja').querySelector('option[value="' + loja + '"]')) el('pmLoja').value = String(loja);
    el('pmCodigo').value = r.codigo; preencherPeloCodigo();
    if(!el('pmEan').value && r.ean) el('pmEan').value = r.ean;
    if(!el('pmDesc').value) el('pmDesc').value = nomeEtiqueta(r.descricao);
    el('precManualForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  mostrarFoto(ean);
  if(SCAN.modo === 'usb'){ el('scanInput').value = texto; el('scanInput').select(); }
}
// Foto: 1º Cosmos (Bluesoft, base brasileira), 2º Open Products/Beauty Facts (base aberta), senão um aviso.
function mostrarFoto(ean){
  var box = el('scanFoto');
  function poe(url, credito){ if(el('scanFoto') !== box) return; box.innerHTML = '<img src="' + esc(url) + '" alt="Foto do produto"><small>' + esc(credito) + '</small>'; }
  function semFoto(){ if(el('scanFoto') === box) box.innerHTML = '<span class="muted">Sem foto nas bases públicas.' + (ean ? ' Use o botão Google Imagens.' : '') + '</span>'; }
  if(!ean){ semFoto(); return; }
  var ean13 = ean.length < 13 ? ('0000000000000' + ean).slice(-13) : ean;
  if(SCAN.fotos.has(ean)){ var f = SCAN.fotos.get(ean); if(f) poe(f.url, f.credito); else semFoto(); return; }
  function guarda(url, credito){ SCAN.fotos.set(ean, url ? { url: url, credito: credito } : null); if(url) poe(url, credito); else semFoto(); }
  function openFacts(){
    var ctl = window.AbortController ? new AbortController() : null, t = setTimeout(function(){ if(ctl) ctl.abort(); }, 7000);
    fetch('https://world.openfoodfacts.org/api/v2/product/' + ean13 + '?product_type=all&fields=image_front_url,image_url', ctl ? { signal: ctl.signal } : undefined)
      .then(function(res){ return res.ok ? res.json() : null; })
      .then(function(j){ clearTimeout(t); var p = j && j.product; var url = p && (p.image_front_url || p.image_url); guarda(url || null, 'Foto: Open Facts'); })
      .catch(function(){ clearTimeout(t); guarda(null); });
  }
  var img = new Image(), t1 = setTimeout(function(){ img.onload = img.onerror = null; openFacts(); }, 6000);
  img.onload = function(){ clearTimeout(t1); if(img.naturalWidth > 20) guarda(img.src, 'Foto: Cosmos (Bluesoft)'); else openFacts(); };
  img.onerror = function(){ clearTimeout(t1); openFacts(); };
  img.src = 'https://cdn-cosmos.bluesoft.com.br/products/' + ean13;
}
el('btnPrecScan').addEventListener('click', abrirScan);
el('scanFechar').addEventListener('click', fecharScan);
el('precScan').addEventListener('click', function(e){ if(e.target === el('precScan')) fecharScan(); });
el('scanBtnUsb').addEventListener('click', function(){ scanModo('usb'); });
el('scanBtnCam').addEventListener('click', function(){ scanModo('camera'); });
el('scanInput').addEventListener('keydown', function(e){ if(e.key === 'Enter'){ e.preventDefault(); consultarScan(el('scanInput').value); } });
el('scanIr').addEventListener('click', function(){ consultarScan(el('scanInput').value); });
el('scanDeNovo').addEventListener('click', function(){ iniciarCamera(); });
document.addEventListener('keydown', function(e){ if(e.key === 'Escape' && !el('precScan').hidden) fecharScan(); });


window.__tool_destroy_precificacao = function(){
  estiloEtiqueta.remove();
  linkFontes.remove();
};

}; // end of window.__tool_init_precificacao
