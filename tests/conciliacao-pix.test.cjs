const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { lerLinhasPdf, lerMatrizXls, lerAbasXlsx } = require('./ler-arquivos-exemplo.cjs');
const root = path.resolve(__dirname, '..');

// Motor da conciliação (cartão e PIX) carregado do mesmo arquivo usado pela tela.
function loadEngine(){
  const context = vm.createContext({ window: {}, pdfjsLib: { GlobalWorkerOptions: {} }, console });
  const shared = fs.readFileSync(path.join(root, 'js/shared.js'), 'utf8');
  vm.runInContext(shared.slice(shared.indexOf('function fmtBRL')), context);
  const source = fs.readFileSync(path.join(root, 'ferramentas/conciliacao/conciliacao.js'), 'utf8');
  vm.runInContext(source.slice(0, source.indexOf('var dropzone =')) + '\nreturn { isRelacaoPix, parseRelacaoPix, parseExtratoPix, conciliarPix, planilhasPix, pixLadoALado, PIX_STATUS, storeName }; };', context);
  return context.window.__tool_init_conciliacao();
}
const engine = loadEngine();
const S = engine.PIX_STATUS;
const plain = value => JSON.parse(JSON.stringify(value));

/* ------------------------------------------------------------------ dados inventados */
const cabecalho = ['FARMÁCIA TESTE Pagina : 0001', 'Relação de Vendas por Período Emissao: 06/11/2026', '** Período: 05/11/26 a 05/11/26 ** Forma Pagto.: CARTEIRA DIGITAL - <Todas>'];
const venda = (registro, sit, hora, valor) => `${registro} ${sit} ${Number(registro) + 1000} 05/11/2026 ${hora} 1/ 1 50 0,0% Cart. Dig ${valor}`;
const extrato = (conta, lancamentos) => [
  ['Associado:', 'EMPRESA TESTE'], ['Conta:', conta], ['Dados referentes ao período de 05/11/2026 a 06/11/2026.'], [],
  ['Data', 'Descrição', 'Documento', 'Valor (R$)', 'Saldo (R$)'], ['', 'Saldo Anterior', '', '', 100],
  ...lancamentos.reduce((linhas, [data, pagador, valor]) => {
    const saldo = Math.round(((linhas.length ? linhas[linhas.length - 1][4] : 100) + valor) * 100) / 100;
    return [...linhas, [data, 'RECEBIMENTO PIX ' + pagador, 'PIX_CRED', valor, saldo]];
  }, [])
];
const extratoLido = (conta, lancamentos) => engine.parseExtratoPix(extrato(conta, lancamentos), { arquivo: 'extrato ' + conta + '.xls', primeiraLinha: 1 });

test('Relação de CARTEIRA DIGITAL é reconhecida como PIX; a de cartão magnético, não', () => {
  assert.equal(engine.isRelacaoPix([...cabecalho, '1-LOJA 1 TESTE', venda(100, 'Bal', '10:00', '10,00')]), true);
  assert.equal(engine.isRelacaoPix(['Relação de Vendas por Período', '1-LOJA 1 JIE', '1232063 Bal 347920 04/11/2026 06:54 3/ 1 106 0,0% Cartao Mag 13,99']), false);
  assert.equal(engine.isRelacaoPix(['Relação de Vendas por Período', '1-LOJA 1 TESTE', venda(100, 'Bal', '10:00', '10,00')]), true);
});

test('Relação PIX: lojas 7 e 6 viram Loja 4 e Loja 5, loja continua na página seguinte e Total da Loja é conferido', () => {
  const rel = engine.parseRelacaoPix([
    ...cabecalho,
    '1-LOJA 1 TESTE', venda(100, 'Bal', '10:00', '10,00'), venda(101, 'Dom', '11:00', '20,00'), 'Total da Loja ...: 30,00',
    '6-LOJA 6 TESTE', venda(300, 'Bal', '09:00', '5,00'),
    'FARMÁCIA TESTE Pagina : 0002', venda(301, 'Bal', '09:30', '7,00'), 'Total da Loja ...: 12,00',
    '7-LOJA 7 TESTE', venda(500, 'Bal', '08:00', '3,00'), 'Total da Loja ...: 4,00',
    'Total Geral .....: 46,00'
  ]);
  assert.deepEqual(plain(rel.vendas.map(v => [v.id, engine.storeName(v.loja), v.registro, v.pagina, v.delivery])), [
    ['S001', 'Loja 1', '100', 1, false], ['S002', 'Loja 1', '101', 1, true],
    ['S003', 'Loja 4', '500', 2, false],
    ['S004', 'Loja 5', '300', 1, false], ['S005', 'Loja 5', '301', 2, false]
  ]);
  assert.deepEqual(plain(rel.periodo), { inicio: '2026-11-05', fim: '2026-11-05' });
  assert.equal(rel.avisos.length, 2);
  assert.match(rel.avisos[0], /Loja 4 \(7-LOJA 7 TESTE\) é R\$ 3,00, mas o "Total da Loja" do PDF é R\$ 4,00/);
  assert.match(rel.avisos[1], /todas as vendas PIX lidas é R\$ 45,00, mas o "Total Geral" do PDF é R\$ 46,00/);
});

test('Relação PIX recusa loja sem conta cadastrada e relatório sem vendas Cart. Dig', () => {
  assert.throws(() => engine.parseRelacaoPix([...cabecalho, '8-LOJA 8 TESTE', venda(1, 'Bal', '10:00', '1,00')]), /8-LOJA 8 TESTE, sem conta PIX cadastrada/);
  assert.throws(() => engine.parseRelacaoPix([...cabecalho, '1-LOJA 1 TESTE', 'Total da Loja ...: 0,00']), /Nenhuma venda "Cart\. Dig"/);
});

test('Extrato: conta pelo cabeçalho, só RECEBIMENTO PIX (mesmo com documento PIX_CRE) e linha do Excel', () => {
  const matriz = [
    ['', ''], ['Associado:', 'EMPRESA TESTE'], ['Cooperativa:', '0000'], ['Conta:', '87041-2'], ['Dados referentes ao período de 05/11/2026 a 06/11/2026.'],
    ['Data', 'Descrição', 'Documento', 'Valor (R$)', 'Saldo (R$)'], ['', 'Saldo Anterior', '', '', 100],
    ['05/11/2026', 'CIELO DEBITO VISA', '123', 50, 150],
    ['05/11/2026', 'RECEBIMENTO PIX 12345678901 CLIENTE TESTE A', 'PIX_CRED', 10, 160],
    ['05/11/2026', 'PAGAMENTO PIX 12345678901 FORNECEDOR TESTE', 'PIX_DEB', -5, 155],
    ['05/11/2026', 'TRANSF ENTRE CONTAS 12345678901 TESTE', 'CX1', 30, 185],
    ['05/11/2026', 'RECEBIMENTO PIX 12345678000199 EMPRESA TESTE B', 'PIX_CRE', 20, 205],
    ['06/11/2026', 'RECEBIMENTO PIX 98765432100 CLIENTE TESTE C', 'PIX_CRED', 7.5, 212.5],
    [], ['Saldo da Conta em 06/11/2026'], ['05/11/2026', 'RECEBIMENTO PIX 11111111111 NAO ENTRA', 'PIX_CRED', 99, 0]
  ];
  const ex = engine.parseExtratoPix(matriz, { arquivo: 'teste.xls', primeiraLinha: 2 });
  assert.equal(ex.conta, '87041-2');
  assert.deepEqual(plain(ex.periodo), { inicio: '2026-11-05', fim: '2026-11-06' });
  assert.deepEqual(plain(ex.pix.map(p => [p.linha, p.data, p.centavos, p.documento, p.pagadorDoc, p.pagadorNome])), [
    [10, '2026-11-05', 1000, 'PIX_CRED', '12345678901', 'CLIENTE TESTE A'],
    [13, '2026-11-05', 2000, 'PIX_CRE', '12345678000199', 'EMPRESA TESTE B'],
    [14, '2026-11-06', 750, 'PIX_CRED', '98765432100', 'CLIENTE TESTE C']
  ]);
  assert.throws(() => engine.parseExtratoPix([['Data', 'Descrição', 'Valor']], { arquivo: 'sem-conta.xls' }), /Conta:/);
});

function cenario(){
  const rel = engine.parseRelacaoPix([
    ...cabecalho,
    '1-LOJA 1 TESTE', venda(10, 'Bal', '10:00', '10,00'), venda(11, 'Dom', '11:00', '20,00'), venda(12, 'Bal', '12:00', '10,00'),
    '2-LOJA 2 TESTE', venda(20, 'Bal', '09:00', '8,00'),
    '3-LOJA 3 TESTE', venda(30, 'Bal', '09:00', '12,00'),
    '6-LOJA 6 TESTE', venda(60, 'Bal', '08:00', '30,00'), venda(61, 'Dom', '13:00', '14,98'), venda(62, 'Bal', '14:00', '43,98'), venda(63, 'Bal', '15:00', '9,94'),
    '7-LOJA 7 TESTE', venda(70, 'Bal', '09:30', '8,00')
  ]);
  const extratos = [
    extratoLido('87041-2', [['05/11/2026', '11111111111 CLIENTE A', 10]]),
    extratoLido('75073-5', [['05/11/2026', '22222222222 CLIENTE B', 8], ['05/11/2026', '33333333333 CLIENTE C', 8]]),
    extratoLido('75079-4', [['05/11/2026', '44444444444 CLIENTE D', 12], ['05/11/2026', '55555555555 CLIENTE E', 50], ['06/11/2026', '66666666666 CLIENTE F', 12]]),
    extratoLido('83679-6', [
      ['05/11/2026', '77777777777 CLIENTE G', 30], ['05/11/2026', '88888888888 CLIENTE H', 20], ['05/11/2026', '99999999999 CLIENTE I', 15],
      ['05/11/2026', '12121212121 CLIENTE J', 5], ['05/11/2026', '12121212121 CLIENTE J', 39], ['05/11/2026', '13131313131 CLIENTE K', 10]
    ])
  ];
  return engine.conciliarPix(rel, extratos);
}

test('regras: valor exato, Dom na conta da Loja 5, pagamento dividido, centavos até 0,05 e Pix usado uma vez', () => {
  const r = cenario();
  const porRegistro = Object.fromEntries(r.vendas.map(v => [v.registro, v]));
  assert.equal(porRegistro['10'].status, S.conciliado);
  assert.equal(porRegistro['12'].status, S.naoEncontrado, 'o único Pix de 10,00 da conta da Loja 1 já foi usado');
  assert.equal(porRegistro['11'].status, S.outraConta);
  assert.equal(porRegistro['11'].contaRecebida, '83679-6');
  assert.match(porRegistro['11'].observacao, /recebida no extrato da Loja 5 \(extrato 83679-6\.xls · conta 83679-6 · linha 8\)/);
  assert.equal(porRegistro['20'].status, S.conciliado);
  assert.equal(porRegistro['70'].status, S.conciliado, 'a Loja 4 recebe na conta da Loja 2');
  assert.equal(porRegistro['70'].contaRecebida, '75073-5');
  assert.equal(porRegistro['61'].status, S.diferenca);
  assert.equal(porRegistro['61'].diferenca, 2);
  assert.equal(porRegistro['62'].status, S.diferenca);
  assert.deepEqual(plain(porRegistro['62'].pix.map(p => p.centavos)), [500, 3900]);
  assert.match(porRegistro['62'].observacao, /Pago em 2 Pix do mesmo pagador \(5,00 \+ 39,00 = 44,00\) para venda de 43,98: recebido 0,02 a mais/);
  assert.equal(porRegistro['63'].status, S.naoEncontrado, '9,94 contra 10,00 passa de 5 centavos');
  assert.deepEqual(plain(r.semVenda.map(p => [p.conta, p.centavos])), [['75079-4', 5000], ['83679-6', 1000]]);
  assert.equal(r.foraDoPeriodo.length, 1);
  assert.equal(new Set(r.pix.filter(p => p.venda).map(p => p.id)).size, r.pix.filter(p => p.venda).length);

  const contas = Object.fromEntries(r.porConta.map(c => [c.conta, c]));
  assert.equal(contas['87041-2'].diferenca, -3000);
  assert.deepEqual(plain(contas['87041-2'].composicao.map(x => [x.tipo, x.valor])), [['outraConta', -2000], ['naoEncontradas', -1000]]);
  assert.match(contas['87041-2'].composicao[0].texto, /Vendas desta loja que caíram no extrato de outra loja \(extrato da Loja 5 · extrato 83679-6\.xls\)/);
  assert.match(contas['83679-6'].composicao[1].texto, /caíram neste extrato \(Loja 1: 1 venda\)/);
  assert.equal(contas['75073-5'].diferenca, 0);
  assert.equal(contas['75079-4'].diferenca, 5000);
  assert.equal(contas['83679-6'].diferenca, 2010);
  assert.deepEqual(plain(contas['83679-6'].composicao.map(x => [x.tipo, x.valor])), [['centavos', 4], ['outrasLojas', 2000], ['semVenda', 1000], ['naoEncontradas', -994]]);
  r.porConta.forEach(c => assert.equal(c.composicao.reduce((s, x) => s + x.valor, 0), c.diferenca, c.conta));
  assert.equal(r.ponte.checagem, 0);
  // Só a venda sem Pix deixa a loja pendente: Pix a mais, centavos a mais e outra conta não.
  assert.deepEqual(plain(r.porLoja.map(l => [l.nome, l.situacao])), [['Loja 1', 'PENDENTE'], ['Loja 2', 'CONCILIADO'], ['Loja 3', 'CONCILIADO'], ['Loja 4', 'CONCILIADO'], ['Loja 5', 'PENDENTE']]);
});

test('vendas lidas lado a lado por loja: delivery de outra loja, Pix a mais na altura do extrato e lojas da mesma conta separadas', () => {
  const r = cenario();
  const linhas = loja => engine.pixLadoALado(r, loja).linhas.map(l => [l.venda ? l.venda.registro : 'sem venda', l.pix.map(p => p.centavos).join('+'), l.pendente ? 'pendente' : l.atencao ? 'atenção' : l.extra ? 'a mais' : 'ok', l.outraLoja ? 'outra loja' : l.outraConta ? 'outra conta' : '']);
  assert.deepEqual(plain(linhas('1')), [['10', '1000', 'ok', ''], ['11', '2000', 'ok', 'outra conta'], ['12', '', 'pendente', '']]);
  assert.deepEqual(plain(linhas('6')), [
    ['60', '3000', 'ok', ''], ['11', '2000', 'ok', 'outra loja'], ['61', '1500', 'ok', ''],
    ['62', '500+3900', 'ok', ''], ['sem venda', '1000', 'a mais', ''], ['63', '', 'pendente', '']
  ]);
  assert.deepEqual(plain(linhas('2')), [['20', '800', 'ok', '']], 'a venda da Loja 4 fica só na aba da Loja 4');
  assert.deepEqual(plain(linhas('7')), [['70', '800', 'ok', '']]);
  assert.deepEqual(plain(linhas('3')), [['30', '1200', 'ok', ''], ['sem venda', '5000', 'a mais', '']]);
  const l5 = engine.pixLadoALado(r, '6');
  assert.deepEqual([l5.vendas, l5.pix, l5.pendentes, l5.atencao, l5.extras, l5.observacoes], [4, 6, 1, 0, 1, 3]);
});

test('Pix a mais não acusa pendência; recebido a menos pede conferência sem deixar a venda pendente', () => {
  const rel = engine.parseRelacaoPix([...cabecalho, '3-LOJA 3 TESTE', venda(1, 'Bal', '10:00', '10,03'), venda(2, 'Bal', '11:00', '20,00')]);
  const r = engine.conciliarPix(rel, [extratoLido('75079-4', [
    ['05/11/2026', '11111111111 CLIENTE A', 10], ['05/11/2026', '22222222222 CLIENTE B', 20], ['05/11/2026', '33333333333 CLIENTE C', 99]
  ])]);
  assert.deepEqual(plain(r.vendas.map(v => [v.status, v.diferenca])), [[S.diferenca, -3], [S.conciliado, 0]]);
  assert.equal(r.naoEncontradas.length, 0);
  assert.equal(r.aMenos.length, 1);
  const loja3 = r.porLoja.find(l => l.loja === '3');
  assert.deepEqual(plain([loja3.situacao, loja3.qtdAMenos, loja3.valorAMenos]), ['CONCILIADO', 1, 3]);
  const lado = engine.pixLadoALado(r, '3');
  assert.deepEqual([lado.pendentes, lado.atencao, lado.extras], [0, 1, 1]);
});

test('centavos: 0,05 entra; 0,06 não; dois Pix de pagadores diferentes não somam', () => {
  const rel = engine.parseRelacaoPix([...cabecalho, '3-LOJA 3 TESTE', venda(1, 'Bal', '10:00', '10,00'), venda(2, 'Bal', '11:00', '20,00'), venda(3, 'Bal', '12:00', '30,00')]);
  const r = engine.conciliarPix(rel, [extratoLido('75079-4', [
    ['05/11/2026', '11111111111 CLIENTE A', 10.05], ['05/11/2026', '22222222222 CLIENTE B', 20.06],
    ['05/11/2026', '33333333333 CLIENTE C', 15], ['05/11/2026', '44444444444 CLIENTE D', 15]
  ])]);
  // 0,06 não entra pela regra dos centavos; como o Pix de 20,06 é o único livre logo depois
  // da venda das 10:00, ele vira PROVÁVEL (casamento por horário, para conferir), não conciliado.
  assert.deepEqual(plain(r.vendas.map(v => v.status)), [S.diferenca, S.provavel, S.naoEncontrado]);
  assert.equal(r.vendas[0].diferenca, 5);
  assert.deepEqual(plain(r.semVenda.map(p => p.centavos)), [1500, 1500]);
  assert.ok(r.avisos.some(a => /Falta o extrato da conta 87041-2/.test(a)));
});

test('extrato de conta fora do cadastro ou repetido é recusado', () => {
  const rel = engine.parseRelacaoPix([...cabecalho, '1-LOJA 1 TESTE', venda(1, 'Bal', '10:00', '10,00')]);
  assert.throws(() => engine.conciliarPix(rel, [extratoLido('99999-9', [])]), /99999-9, que não está no cadastro PIX/);
  assert.throws(() => engine.conciliarPix(rel, [extratoLido('87041-2', []), extratoLido('87041-2', [])]), /dois extratos da conta 87041-2/);
});

/* ------------------------------------------------------------------ arquivos reais */
// As provas com os arquivos reais (valores e registros das lojas) ficam em exemplos/provas-reais-pix.cjs,
// fora do Git junto com os arquivos. Sem elas, aparece um teste pulado.
const provasReais = path.join(root, 'exemplos/provas-reais-pix.cjs');
if(fs.existsSync(provasReais)) require(provasReais)({ test, assert, fs, path, root, engine, S, plain, lerLinhasPdf, lerMatrizXls, lerAbasXlsx });
else test('provas com os arquivos reais', { skip: 'exemplos/provas-reais-pix.cjs não está nesta máquina (fica fora do Git)' }, () => {});

/* ------------------------------------------------------------------ casamento por horário (dados inventados) */
// O extrato não traz hora: a hora de cada Pix vem das vendas de balcão já casadas sem dúvida
// (valor único na conta) que ficam antes e depois dele no extrato. Nos extratos inventados
// o primeiro lançamento fica na linha 7.
function cenarioHorario(){
  const rel = engine.parseRelacaoPix([
    ...cabecalho,
    '1-LOJA 1 TESTE', venda(10, 'Dom', '13:25', '91,71'),
    '2-LOJA 2 TESTE', venda(20, 'Bal', '09:00', '11,11'), venda(21, 'Bal', '15:00', '15,67'), venda(22, 'Bal', '17:00', '22,22'),
    '6-LOJA 6 TESTE',
    venda(60, 'Bal', '08:00', '10,01'), venda(61, 'Dom', '09:30', '141,05'), venda(62, 'Dom', '11:37', '380,00'), venda(63, 'Bal', '12:00', '20,02'),
    venda(64, 'Bal', '14:00', '30,03'), venda(65, 'Dom', '20:00', '50,00'), venda(66, 'Bal', '16:00', '9,90'), venda(67, 'Bal', '22:00', '40,04'),
    '7-LOJA 7 TESTE', venda(70, 'Bal', '12:00', '15,67'), venda(73, 'Bal', '15:10', '15,67'), venda(72, 'Bal', '17:20', '14,99'), venda(71, 'Bal', '17:24', '15,67')
  ]);
  const extratos = [
    extratoLido('87041-2', []),
    extratoLido('75073-5', [
      ['05/11/2026', '20000000001 CLIENTE A', 11.11],  // 7  · âncora 09:00
      ['05/11/2026', '20000000009 CLIENTE R', 380],    // 8  · delivery da Loja 5 na conta errada
      ['05/11/2026', '20000000002 CLIENTE B', 15.67],  // 9  · ~12:00
      ['05/11/2026', '20000000003 CLIENTE C', 15.67],  // 10 · ~15:00
      ['05/11/2026', '20000000010 CLIENTE L', 15.99],  // 11 · 15,67 das 15:10 pago com 0,32 a mais
      ['05/11/2026', '20000000006 CLIENTE F', 22.22],  // 12 · âncora 17:00
      ['05/11/2026', '20000000004 CLIENTE D', 14.99],  // 13 · âncora 17:20
      ['05/11/2026', '20000000005 CLIENTE E', 15.67]   // 14 · ~17:24
    ]),
    extratoLido('75079-4', []),
    extratoLido('83679-6', [
      ['05/11/2026', '60000000001 CLIENTE G', 10.01],  // 7  · âncora 08:00
      ['05/11/2026', '60000000002 CLIENTE H', 143.93], // 8  · delivery das 09:30 pago a maior
      ['05/11/2026', '60000000003 CLIENTE I', 20.02],  // 9  · âncora 12:00
      ['05/11/2026', '60000000004 CLIENTE P', 34.98],    // 10 · delivery da Loja 1 em 2 Pix
      ['05/11/2026', '60000000004 CLIENTE P', 57],       // 11
      ['05/11/2026', '60000000005 CLIENTE J', 30.03],  // 12 · âncora 14:00
      ['05/11/2026', '60000000006 CLIENTE K', 10.20],  // 13 · balcão de 9,90 às 16:00 pago com 0,30 a mais
      ['05/11/2026', '60000000007 CLIENTE L', 40.04],  // 14 · âncora 22:00
      ['05/11/2026', '60000000008 CLIENTE M', 52]      // 15 · depois das 22:00: longe do delivery das 20:00
    ])
  ];
  return engine.conciliarPix(rel, extratos);
}

test('horário: delivery pago a maior vira PROVÁVEL (1 Pix ou 2 do mesmo pagador), com a janela estimada', () => {
  const r = cenarioHorario();
  const v = reg => r.vendas.find(x => x.registro === reg);
  assert.equal(v('61').status, S.provavel);
  assert.deepEqual(plain([v('61').pix.map(p => p.linha), v('61').diferenca]), [[8], 288]);
  assert.match(v('61').observacao, /Provável delivery pago a maior.*entre 08:00 e 12:00 \(venda registrada às 09:30\)/);
  assert.equal(v('10').status, S.provavel, 'delivery da Loja 1 na conta do delivery, em 2 Pix do mesmo pagador');
  assert.deepEqual(plain([v('10').contaRecebida, v('10').pix.map(p => p.linha), v('10').diferenca]), ['83679-6', [10, 11], 27]);
  assert.equal(v('66').status, S.provavel, 'balcão com R$ 0,30 a mais e janela fechada dos dois lados');
  assert.match(v('66').observacao, /único Pix livre compatível.*entre 14:00 e 22:00/);
  assert.equal(v('65').status, S.naoEncontrado, 'Pix de 52,00 depois das 22:00 está longe demais do delivery das 20:00');
  assert.deepEqual(plain(r.semVenda.map(p => [p.conta, p.linha])), [['83679-6', 15]]);
});

test('horário: delivery com valor exato em conta fora da regra pede confirmação', () => {
  const r = cenarioHorario();
  const v = r.vendas.find(x => x.registro === '62');
  assert.equal(v.status, S.foraDaRegra);
  assert.deepEqual(plain([v.contaRecebida, v.pix.map(p => p.linha)]), ['75073-5', [8]]);
  assert.match(v.observacao, /conta fora da regra.*entre 09:00 e 17:00 \(venda registrada às 11:37\)/);
  const contas = Object.fromEntries(r.porConta.map(c => [c.conta, c]));
  assert.ok(contas['75073-5'].composicao.some(x => x.tipo === 'outrasLojas' && /Loja 5: 1 venda/.test(x.texto)));
  r.porConta.forEach(c => assert.equal(c.composicao.reduce((s, x) => s + x.valor, 0), c.diferenca, c.conta));
});

test('horário: valor repetido na conta é redistribuído pela ordem do extrato e o que sobra fica PROVÁVEL', () => {
  const r = cenarioHorario();
  const v = reg => r.vendas.find(x => x.registro === reg);
  // Quatro vendas de 15,67 e três Pix de 15,67. Pela ordem simples, a das 17:24 ficaria sem Pix;
  // pela ordem do extrato, o Pix da linha 14 é dela e a das 15:10 fica com o 15,99 da linha 11.
  assert.deepEqual(plain(['70', '21', '71', '73'].map(reg => [v(reg).status, v(reg).pix.map(p => p.linha)])), [
    [S.conciliado, [9]], [S.conciliado, [10]], [S.conciliado, [14]], [S.provavel, [11]]
  ]);
  assert.match(v('71').observacao, /Pix escolhido pela ordem do extrato/);
  assert.equal(v('70').observacao, '', 'quem não trocou de Pix não ganha observação');
  assert.equal(r.ponte.checagem, 0);
  assert.deepEqual(plain(r.porLoja.map(l => [l.nome, l.situacao, l.qtdConferir])), [
    ['Loja 1', 'CONFERIR', 1], ['Loja 2', 'CONCILIADO', 0], ['Loja 3', 'SEM VENDAS PIX', 0], ['Loja 4', 'CONFERIR', 1], ['Loja 5', 'PENDENTE', 3]
  ]);
  assert.equal(r.conferir.length, 5);
  assert.ok(r.pix.filter(p => p.venda && p.venda.status === S.provavel).every(p => p.situacao === S.provavel));
  const lado = engine.pixLadoALado(r, '6');
  assert.deepEqual([lado.pendentes, lado.atencao], [1, 4], 'na Loja 5: o delivery das 20:00 pendente; 3 vendas dela e o delivery da Loja 1 para conferir');
});

test('horário: no fim do dia (referência de um lado só) o balcão casa até 1 h 30 depois da última referência', () => {
  const rel = engine.parseRelacaoPix([...cabecalho, '3-LOJA 3 TESTE', venda(1, 'Bal', '10:00', '10,00'), venda(2, 'Bal', '11:00', '20,00'), venda(3, 'Bal', '12:00', '30,00')]);
  const r = engine.conciliarPix(rel, [extratoLido('75079-4', [['05/11/2026', '11111111111 CLIENTE A', 10], ['05/11/2026', '22222222222 CLIENTE B', 20.30], ['05/11/2026', '33333333333 CLIENTE C', 30.30]])]);
  assert.deepEqual(plain(r.vendas.map(v => v.status)), [S.conciliado, S.provavel, S.naoEncontrado], 'a venda das 12:00 está a 2 h da última referência (10:00)');
  assert.match(r.vendas[1].observacao, /depois das 10:00 \(venda registrada às 11:00\)/);
});

test('horário: venda de balcão de outra loja pode casar na conta da POS da Loja 5; delivery grande aceita até 2%', () => {
  const rel = engine.parseRelacaoPix([
    ...cabecalho,
    '1-LOJA 1 TESTE', venda(10, 'Bal', '18:39', '32,74'),
    '6-LOJA 6 TESTE', venda(60, 'Bal', '17:30', '10,01'), venda(61, 'Bal', '19:30', '20,02'), venda(62, 'Dom', '19:52', '389,82'), venda(63, 'Bal', '21:00', '30,03')
  ]);
  const r = engine.conciliarPix(rel, [extratoLido('87041-2', []), extratoLido('83679-6', [
    ['05/11/2026', '60000000001 CLIENTE G', 10.01],  // 7  · âncora 17:30
    ['05/11/2026', '60000000002 CLIENTE Q', 328.41],    // 8  · delivery de 389,82 em 2 Pix (R$ 3,59 a mais)
    ['05/11/2026', '60000000003 CLIENTE S', 33],         // 9  · balcão da Loja 1 às 18:39, pago na POS da Loja 5
    ['05/11/2026', '60000000004 CLIENTE I', 20.02],  // 10 · âncora 19:30
    ['05/11/2026', '60000000002 CLIENTE Q', 65],        // 11
    ['05/11/2026', '60000000005 CLIENTE J', 30.03]   // 12 · âncora 21:00
  ])]);
  const v = reg => r.vendas.find(x => x.registro === reg);
  assert.deepEqual(plain([v('10').status, v('10').contaRecebida, v('10').pix.map(p => p.linha)]), [S.provavel, '83679-6', [9]]);
  assert.match(v('10').observacao, /Venda da Loja 1 recebida no extrato da Loja 5/);
  assert.deepEqual(plain([v('62').status, v('62').pix.map(p => p.linha), v('62').diferenca]), [S.provavel, [8, 11], 359]);
});

/* ------------------------------------------------------------------ extrato fora da ordem do banco */
// Linhas reordenadas no Excel (ex.: classificar pelo Valor): a ordem é refeita pelo Saldo.
function embaralhar(matriz){
  const inicio = matriz.findIndex(l => l[1] === 'Saldo Anterior') + 1;
  const corpo = matriz.slice(inicio).sort((a, b) => b[3] - a[3]);
  return [...matriz.slice(0, inicio), ...corpo];
}
test('extrato reordenado: a ordem do banco é refeita pelo saldo e o resultado não muda', () => {
  const normal = cenarioHorario();
  const rel = engine.parseRelacaoPix([
    ...cabecalho,
    '1-LOJA 1 TESTE', venda(10, 'Dom', '13:25', '91,71'),
    '2-LOJA 2 TESTE', venda(20, 'Bal', '09:00', '11,11'), venda(21, 'Bal', '15:00', '15,67'), venda(22, 'Bal', '17:00', '22,22'),
    '6-LOJA 6 TESTE',
    venda(60, 'Bal', '08:00', '10,01'), venda(61, 'Dom', '09:30', '141,05'), venda(62, 'Dom', '11:37', '380,00'), venda(63, 'Bal', '12:00', '20,02'),
    venda(64, 'Bal', '14:00', '30,03'), venda(65, 'Dom', '20:00', '50,00'), venda(66, 'Bal', '16:00', '9,90'), venda(67, 'Bal', '22:00', '40,04'),
    '7-LOJA 7 TESTE', venda(70, 'Bal', '12:00', '15,67'), venda(73, 'Bal', '15:10', '15,67'), venda(72, 'Bal', '17:20', '14,99'), venda(71, 'Bal', '17:24', '15,67')
  ]);
  const lancamentos = {
    '75073-5': [['05/11/2026', '20000000001 CLIENTE A', 11.11], ['05/11/2026', '20000000009 CLIENTE R', 380], ['05/11/2026', '20000000002 CLIENTE B', 15.67], ['05/11/2026', '20000000003 CLIENTE C', 15.67],
      ['05/11/2026', '20000000010 CLIENTE L', 15.99], ['05/11/2026', '20000000006 CLIENTE F', 22.22], ['05/11/2026', '20000000004 CLIENTE D', 14.99], ['05/11/2026', '20000000005 CLIENTE E', 15.67]],
    '83679-6': [['05/11/2026', '60000000001 CLIENTE G', 10.01], ['05/11/2026', '60000000002 CLIENTE H', 143.93], ['05/11/2026', '60000000003 CLIENTE I', 20.02], ['05/11/2026', '60000000004 CLIENTE P', 34.98],
      ['05/11/2026', '60000000004 CLIENTE P', 57], ['05/11/2026', '60000000005 CLIENTE J', 30.03], ['05/11/2026', '60000000006 CLIENTE K', 10.20], ['05/11/2026', '60000000007 CLIENTE L', 40.04], ['05/11/2026', '60000000008 CLIENTE M', 52]]
  };
  const lido = conta => engine.parseExtratoPix(embaralhar(extrato(conta, lancamentos[conta])), { arquivo: 'extrato ' + conta + '.xls', primeiraLinha: 1 });
  const ex2 = lido('75073-5'), ex5 = lido('83679-6');
  assert.deepEqual([ex2.ordem, ex5.ordem], ['refeita', 'refeita']);
  const r = engine.conciliarPix(rel, [extratoLido('87041-2', []), ex2, extratoLido('75079-4', []), ex5]);
  const resumo = x => plain(x.vendas.map(v => [v.registro, v.status, v.pix.map(p => p.centavos)]).sort((a, b) => a[0].localeCompare(b[0])));
  assert.deepEqual(resumo(r), resumo(normal), 'mesmo casamento do extrato na ordem do banco');
  assert.equal(r.avisos.filter(a => /não estava na ordem do banco.*refeita pela coluna Saldo/.test(a)).length, 2);
  assert.ok(normal.avisos.every(a => !/ordem do banco/.test(a)), 'extrato na ordem do banco não gera aviso');
});

test('extrato reordenado sem como refazer a ordem: casamentos por horário desligados, com aviso', () => {
  const rel = engine.parseRelacaoPix([...cabecalho, '6-LOJA 6 TESTE', venda(60, 'Bal', '08:00', '10,01'), venda(61, 'Dom', '09:30', '141,05'), venda(63, 'Bal', '12:00', '20,02')]);
  const matriz = embaralhar(extrato('83679-6', [['05/11/2026', '60000000001 CLIENTE G', 10.01], ['05/11/2026', '60000000002 CLIENTE H', 143.93], ['05/11/2026', '60000000003 CLIENTE I', 20.02]]));
  matriz.forEach(l => { if(/^\d{2}\//.test(l[0])) l[4] = 0; });  // saldo apagado
  const ex = engine.parseExtratoPix(matriz, { arquivo: 'x.xls', primeiraLinha: 1 });
  assert.equal(ex.ordem, 'desconhecida');
  const r = engine.conciliarPix(rel, [ex]);
  assert.equal(r.vendas.find(v => v.registro === '61').status, S.naoEncontrado);
  assert.ok(r.avisos.some(a => /não deu para refazer a ordem pelo saldo.*desligados/.test(a)));
});
