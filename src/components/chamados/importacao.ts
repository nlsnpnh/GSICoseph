// =====================================================================
// Importacao de chamados da V2/Movidesk (CSV).
//
// Codigo puro: le o arquivo, casa cada linha com os cadastros que JA existem
// (unidades, apelidos, categorias, contrato) e devolve as linhas prontas e as
// com erro. Nada e gravado aqui; a tela mostra a previa e, confirmada, manda
// as linhas validas para a funcao `importar_chamados` do banco.
// =====================================================================

import type { Contrato } from "@/data/contratos";
import type { UnidadePredial } from "@/data/unidades";
import {
  PRIORIDADES, STATUS_ENCERRADOS, calcPrazo, slaDaPrioridade,
  type Prioridade, type StatusChamado,
} from "@/data/chamados";

// ── CSV ──────────────────────────────────────────────────────────────
/**
 * Le CSV com aspas (campo pode ter ";" e quebra de linha dentro). O
 * separador e o que aparecer mais no cabecalho entre ";" e ",": a planilha
 * do TJ sai com ";", a exportacao do Movidesk pode sair com ",".
 */
export function lerCSV(texto: string): Record<string, string>[] {
  const t = texto.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const primeira = t.slice(0, t.indexOf("\n") === -1 ? t.length : t.indexOf("\n"));
  const sep = (primeira.match(/;/g)?.length ?? 0) >= (primeira.match(/,/g)?.length ?? 0) ? ";" : ",";

  const linhas: string[][] = [];
  let linha: string[] = [];
  let campo = "";
  let aspas = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (aspas) {
      if (c === '"') {
        if (t[i + 1] === '"') { campo += '"'; i++; } else aspas = false;
      } else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === sep) { linha.push(campo); campo = ""; }
    else if (c === "\n") { linha.push(campo); linhas.push(linha); linha = []; campo = ""; }
    else campo += c;
  }
  if (campo || linha.length) { linha.push(campo); linhas.push(linha); }

  const [cab, ...resto] = linhas;
  if (!cab) return [];
  const chaves = cab.map(chaveColuna);
  return resto
    .filter((l) => l.some((v) => v.trim() !== ""))
    .map((l) => Object.fromEntries(chaves.map((k, i) => [k, (l[i] ?? "").trim()])));
}

/** "Data de Abertura" -> "data_de_abertura": cabecalho sem acento nem caixa. */
export const chaveColuna = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

/** Aceita as colunas do arquivo montado para o SIG e as da exportacao crua. */
const COLUNAS: Record<string, string[]> = {
  numero:      ["numero_v2", "numero", "ticket", "id"],
  cliente:     ["cliente_v2", "cliente"],
  unidade:     ["unidade_predial", "unidade"],
  contrato:    ["contrato"],
  solicitante: ["solicitante_gestor", "solicitante"],
  categoria:   ["categoria"],
  prioridade:  ["prioridade", "urgencia"],
  assunto:     ["assunto"],
  responsavel: ["responsavel_prestador", "responsavel"],
  status:      ["status"],
  ultimaAcao:  ["data_ultima_acao", "ultima_acao", "data_da_ultima_acao"],
  abertura:    ["data_abertura", "aberto_em", "data_de_abertura", "abertura"],
  fechamento:  ["data_fechamento", "fechado_em", "data_de_fechamento", "resolvido_em", "fechamento"],
  descricao:   ["descricao"],
};

const campo = (r: Record<string, string>, nome: keyof typeof COLUNAS) => {
  for (const k of COLUNAS[nome]) if (r[k]) return r[k];
  return "";
};

// ── Normalizacoes ────────────────────────────────────────────────────
/**
 * Compara nomes de unidade ignorando caixa, espacos e o tipo de traco
 * ("-", "–", "—"): "Fórum X - Ariquemes - RO" casa com "Fórum X – Ariquemes – RO".
 */
export const normalizarNome = (s: string) =>
  s.normalize("NFC").toLowerCase().replace(/[-–—]/g, " ").replace(/\s+/g, " ").trim();

/**
 * Data da V2 ("dd/mm/aaaa hh:mm", com ou sem segundos, ou "aaaa-mm-dd") para
 * instante ISO. A V2 registra no horario de Porto Velho (UTC-4, sem horario
 * de verao): o deslocamento vai explicito, senao o navegador leria como hora
 * local dele e um chamado das 21h poderia cair no dia seguinte.
 */
export function dataV2(s: string): string | null {
  const t = s.trim();
  let m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  let ano: string, mes: string, dia: string, hh = "00", mi = "00", ss = "00";
  if (m) {
    [, dia, mes, ano] = m;
    if (m[4]) { hh = m[4]; mi = m[5]; ss = m[6] ?? "00"; }
  } else {
    m = t.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
    if (!m) return null;
    [, ano, mes, dia] = m;
    if (m[4]) { hh = m[4]; mi = m[5]; ss = m[6] ?? "00"; }
  }
  const p = (v: string) => v.padStart(2, "0");
  const iso = `${ano}-${p(mes)}-${p(dia)}T${p(hh)}:${p(mi)}:${p(ss)}-04:00`;
  const d = new Date(iso);
  // Rejeita 31/02 e afins: o Date "corrige" para marco em silencio.
  if (Number.isNaN(d.getTime())) return null;
  const volta = new Date(d.getTime() - 4 * 3600_000).toISOString();
  if (volta.slice(0, 10) !== `${ano}-${p(mes)}-${p(dia)}`) return null;
  return iso;
}

/** Status da V2/Movidesk para o fluxo do SIG (que ja tem os 8 estados). */
export function statusV2(s: string): StatusChamado | null {
  const k = chaveColuna(s);
  const mapa: Record<string, StatusChamado> = {
    novo: "Novo",
    aberto: "Aberto",
    encaminhado: "Encaminhado",
    em_andamento: "Em atendimento",
    em_atendimento: "Em atendimento",
    aguardando: "Aguardando prestador",
    aguardando_prestador: "Aguardando prestador",
    parado: "Aguardando prestador",
    resolvido: "Resolvido",
    fechado: "Fechado",
    cancelado: "Cancelado",
  };
  return mapa[k] ?? null;
}

const ehGeral = (unidade: string) =>
  /^\(?\s*(tjro\s*[-–—]?\s*)?geral\b/i.test(unidade.trim()) || /todas as unidades/i.test(unidade);

// ── Linha pronta para o banco ────────────────────────────────────────
export type LinhaImportacao = {
  linha: number;                 // linha no arquivo (cabecalho = 1)
  numero: string;
  unidade_id: string | null;
  geral: boolean;
  categoria: string;
  servico: string;
  prioridade: Prioridade;
  assunto: string;
  descricao: string;
  solicitante_nome: string;
  responsavel_nome: string;
  status: StatusChamado;
  aberto_em: string;
  /** Vencimento (YYYY-MM-DD) pelo SLA do contrato; null sem SLA ou com abertura estimada. */
  prazo: string | null;
  fechado_em: string | null;
  ultima_acao: string;
  data_abertura_estimada: boolean;
  cliente_origem: string;
};

export type ErroImportacao = { linha: number; numero: string; motivos: string[] };

export type Previa = {
  validas: LinhaImportacao[];
  erros: ErroImportacao[];
};

export type Cadastros = {
  unidades: Pick<UnidadePredial, "id" | "nome" | "apelidos" | "responsavel_local">[];
  categorias: string[];          // nomes cadastrados (ativos ou nao)
  contrato: Pick<Contrato, "id" | "numero" | "unidade_ids">
    & Partial<Pick<Contrato, "sla_dias" | "sla_dias_prioridade">>;
};

export function montarPrevia(registros: Record<string, string>[], cad: Cadastros): Previa {
  // Nome e apelidos apontam para a mesma unidade. Apelido repetido em duas
  // unidades fica de fora: casar pelo acaso seria pior que acusar erro.
  const porNome = new Map<string, Cadastros["unidades"][number]>();
  const ambiguos = new Set<string>();
  for (const u of cad.unidades) {
    for (const n of [u.nome, ...(u.apelidos ?? [])]) {
      const k = normalizarNome(n);
      const ja = porNome.get(k);
      if (ja && ja.id !== u.id) ambiguos.add(k);
      else porNome.set(k, u);
    }
  }
  ambiguos.forEach((k) => porNome.delete(k));

  const categorias = new Map(cad.categorias.map((c) => [c.toLowerCase(), c]));
  const vistos = new Set<string>();
  const validas: LinhaImportacao[] = [];
  const erros: ErroImportacao[] = [];

  registros.forEach((r, i) => {
    const linha = i + 2;
    const motivos: string[] = [];
    const numero = campo(r, "numero");
    if (!numero) motivos.push("sem número do chamado");
    else if (vistos.has(numero)) motivos.push("número repetido no arquivo");
    vistos.add(numero);

    // Unidade: pelo nome da coluna unidade_predial; sem ela, pelo cliente da
    // V2 (que esta cadastrado como apelido da unidade).
    const textoUnidade = campo(r, "unidade");
    const cliente = campo(r, "cliente");
    const geral = ehGeral(textoUnidade);
    const unidade = geral
      ? null
      : porNome.get(normalizarNome(textoUnidade)) ?? (cliente ? porNome.get(normalizarNome(cliente)) : undefined) ?? null;
    if (!geral && !unidade) {
      motivos.push(`unidade não encontrada: "${textoUnidade || cliente || "vazia"}"`);
    } else if (unidade && !cad.contrato.unidade_ids.includes(unidade.id)) {
      motivos.push(`o contrato ${cad.contrato.numero} não atende a unidade "${unidade.nome}"`);
    }

    // Contrato na linha so e conferido se trouxer um numero ("115/2023"); o
    // arquivo montado traz um texto de lembrete, que nao e contrato.
    const textoContrato = campo(r, "contrato");
    const numContrato = textoContrato.match(/\d+\/\d{4}/)?.[0];
    if (numContrato && numContrato !== cad.contrato.numero) {
      motivos.push(`contrato ${numContrato} na linha difere do escolhido (${cad.contrato.numero})`);
    }

    // "Servidor*" no arquivo marca categoria nova; o asterisco nao faz parte do nome.
    const textoCategoria = campo(r, "categoria").replace(/\*+\s*$/, "").trim();
    const categoria = categorias.get(textoCategoria.toLowerCase());
    if (!categoria) motivos.push(`categoria não cadastrada: "${textoCategoria || "vazia"}"`);

    const textoPrioridade = campo(r, "prioridade") || "Média";
    const prioridade = PRIORIDADES.find((p) => p.toLowerCase() === textoPrioridade.toLowerCase());
    if (!prioridade) motivos.push(`prioridade desconhecida: "${textoPrioridade}"`);

    const status = statusV2(campo(r, "status"));
    if (!status) motivos.push(`status desconhecido: "${campo(r, "status") || "vazio"}"`);

    const assunto = campo(r, "assunto");
    if (!assunto) motivos.push("sem assunto");

    // Datas: abertura vazia usa a ultima acao e fica marcada como estimada;
    // encerrado sem data de fechamento fecha na ultima acao.
    const ultima = dataV2(campo(r, "ultimaAcao"));
    const abertura = dataV2(campo(r, "abertura"));
    const fechamentoInf = dataV2(campo(r, "fechamento"));
    for (const [nome, texto, valor] of [
      ["última ação", campo(r, "ultimaAcao"), ultima],
      ["abertura", campo(r, "abertura"), abertura],
      ["fechamento", campo(r, "fechamento"), fechamentoInf],
    ] as const) {
      if (texto && !valor) motivos.push(`data de ${nome} inválida: "${texto}"`);
    }
    const abertoEm = abertura ?? ultima;
    if (!abertoEm) motivos.push("sem data de abertura nem de última ação");

    const encerrado = status ? STATUS_ENCERRADOS.includes(status) || status === "Resolvido" : false;
    const fechadoEm = encerrado ? (fechamentoInf ?? ultima ?? abertoEm) : null;
    if (abertoEm && fechadoEm && new Date(fechadoEm) < new Date(abertoEm)) {
      motivos.push("data de fechamento anterior à de abertura");
    }

    if (motivos.length) {
      erros.push({ linha, numero, motivos });
      return;
    }

    validas.push({
      linha,
      numero,
      unidade_id: unidade?.id ?? null,
      geral,
      categoria: categoria!,
      servico: categoria === "Preventiva" ? "Manutenção preventiva" : "Manutenção corretiva",
      prioridade: prioridade!,
      assunto,
      descricao: campo(r, "descricao") || assunto,
      // O gestor da unidade e o solicitante quando o arquivo nao disser outro.
      solicitante_nome: campo(r, "solicitante") || unidade?.responsavel_local || "",
      responsavel_nome: campo(r, "responsavel"),
      status: status!,
      aberto_em: abertoEm!,
      // Prazo contado de uma abertura estimada cobraria o prestador por um
      // dia que ninguem sabe se e o certo.
      prazo: abertura
        ? calcPrazo(abertura, slaDaPrioridade({
          sla_dias: cad.contrato.sla_dias ?? null,
          sla_dias_prioridade: cad.contrato.sla_dias_prioridade ?? {},
        }, prioridade!)) || null
        : null,
      fechado_em: fechadoEm,
      ultima_acao: ultima ?? fechadoEm ?? abertoEm!,
      data_abertura_estimada: !abertura,
      cliente_origem: cliente,
    });
  });

  return { validas, erros };
}

/** Situacao de cada linha valida frente ao que ja esta no banco. */
export type Destino = "criar" | "atualizar" | "ignorar";

export function destinoDaLinha(
  numero: string,
  existentes: Map<string, { origem: string }>,
): Destino {
  const ja = existentes.get(numero);
  if (!ja) return "criar";
  // Chamado manual com o mesmo numero nunca e sobrescrito (o banco tambem recusa).
  return ja.origem === "V2/Movidesk" ? "atualizar" : "ignorar";
}
