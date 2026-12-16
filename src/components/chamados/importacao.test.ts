import { describe, expect, it } from "vitest";
import {
  dataV2, destinoDaLinha, lerCSV, montarPrevia, normalizarNome, statusV2, type Cadastros,
} from "./importacao";

const CAB =
  "numero_v2;cliente_v2;unidade_predial;contrato;solicitante_gestor;servico;categoria;prioridade;" +
  "assunto;responsavel_prestador;status;data_ultima_acao;data_abertura;data_fechamento;descricao";

const linha = (over: Partial<Record<string, string>> = {}) => {
  const v = {
    numero_v2: "31061", cliente_v2: "FÓRUM X - ARIQUEMES", unidade_predial: "Fórum X - Ariquemes - RO",
    contrato: "V2 INTEGRADORA (contrato vigente – confirmar)", solicitante_gestor: "",
    servico: "Manutenção corretiva", categoria: "Câmera", prioridade: "Média",
    assunto: "Câmera sem imagem", responsavel_prestador: "Beatriz", status: "Fechado",
    data_ultima_acao: "02/10/2026 13:58", data_abertura: "", data_fechamento: "", descricao: "",
    ...over,
  };
  return CAB.split(";").map((k) => `"${v[k as keyof typeof v] ?? ""}"`).join(";");
};

const csv = (...linhas: string[]) => "﻿" + [CAB, ...linhas].join("\r\n");

const CAD: Cadastros = {
  unidades: [
    { id: "u-ariq", nome: "Fórum X – Ariquemes – RO", apelidos: [], responsavel_local: "Gestora Ariquemes" },
    { id: "u-sede", nome: "Edifício Sede – Porto Velho – RO", apelidos: ["CIM - CENTRO INTEGRADO DE MONITORAMENTO"], responsavel_local: "Gestor Sede" },
  ],
  categorias: ["Câmera", "Preventiva", "Servidor", "Outros"],
  contrato: { id: "k-115", numero: "115/2023", unidade_ids: ["u-ariq", "u-sede"] },
};

const previa = (...linhas: string[]) => montarPrevia(lerCSV(csv(...linhas)), CAD);

describe("lerCSV", () => {
  it("le BOM, CRLF, aspas e ponto e virgula dentro do campo", () => {
    const r = lerCSV('﻿numero;assunto\r\n"1";"Porta; não trava"\r\n');
    expect(r).toEqual([{ numero: "1", assunto: "Porta; não trava" }]);
  });

  it("aceita virgula como separador e cabecalho com acento", () => {
    const r = lerCSV("Número,Data de Abertura\n10,01/11/2026 08:00\n");
    expect(r).toEqual([{ numero: "10", data_de_abertura: "01/11/2026 08:00" }]);
  });
});

describe("dataV2", () => {
  it("le a hora como Porto Velho (UTC-4), nao como a do navegador", () => {
    const iso = dataV2("02/10/2026 21:30")!;
    expect(new Date(iso).toISOString()).toBe("2026-10-03T01:30:00.000Z");
  });

  it("aceita data sem hora e formato ISO", () => {
    expect(dataV2("2026-11-05")).toBe("2026-11-05T00:00:00-04:00");
    expect(dataV2("5/11/2026")).toBe("2026-11-05T00:00:00-04:00");
  });

  it("recusa data impossivel em vez de rolar para o mes seguinte", () => {
    expect(dataV2("31/02/2026 10:00")).toBeNull();
    expect(dataV2("ontem")).toBeNull();
  });
});

describe("statusV2", () => {
  it("mapeia os status da V2 para o fluxo existente", () => {
    expect(statusV2("Fechado")).toBe("Fechado");
    expect(statusV2("Em andamento")).toBe("Em atendimento");
    expect(statusV2("Aguardando")).toBe("Aguardando prestador");
    expect(statusV2("Parado")).toBe("Aguardando prestador");
    expect(statusV2("xyz")).toBeNull();
  });
});

describe("normalizarNome", () => {
  it("ignora tipo de traco, espacos e caixa", () => {
    expect(normalizarNome("Fórum X - Ariquemes - RO")).toBe(normalizarNome("Fórum  X – ARIQUEMES –  RO"));
  });
});

describe("montarPrevia", () => {
  it("casa a unidade pelo nome mesmo com traco diferente", () => {
    const { validas, erros } = previa(linha());
    expect(erros).toEqual([]);
    expect(validas[0].unidade_id).toBe("u-ariq");
  });

  it("sem abertura usa a ultima acao e marca como estimada; fechado fecha na ultima acao", () => {
    const [l] = previa(linha()).validas;
    expect(l.aberto_em).toBe("2026-10-02T13:58:00-04:00");
    expect(l.fechado_em).toBe("2026-10-02T13:58:00-04:00");
    expect(l.data_abertura_estimada).toBe(true);
  });

  it("com abertura informada nao e estimada", () => {
    const [l] = previa(linha({ data_abertura: "01/10/2026 09:00" })).validas;
    expect(l.aberto_em).toBe("2026-10-01T09:00:00-04:00");
    expect(l.data_abertura_estimada).toBe(false);
  });

  it("chamado novo nao ganha data de fechamento", () => {
    const [l] = previa(linha({ status: "Novo" })).validas;
    expect(l.fechado_em).toBeNull();
  });

  it("tira o asterisco da categoria nova", () => {
    const [l] = previa(linha({ categoria: "Servidor*" })).validas;
    expect(l.categoria).toBe("Servidor");
  });

  it("Preventiva vira manutencao preventiva; o resto, corretiva", () => {
    const r = previa(linha({ categoria: "Preventiva" }), linha({ numero_v2: "2", categoria: "Câmera" }));
    expect(r.validas.map((l) => l.servico)).toEqual(["Manutenção preventiva", "Manutenção corretiva"]);
  });

  it("descricao vazia vira o assunto; solicitante vazio vira o responsavel da unidade", () => {
    const [l] = previa(linha()).validas;
    expect(l.descricao).toBe("Câmera sem imagem");
    expect(l.solicitante_nome).toBe("Gestora Ariquemes");
  });

  it("reconhece o chamado geral", () => {
    const [l] = previa(linha({ unidade_predial: "(GERAL – todas as unidades)" })).validas;
    expect(l.geral).toBe(true);
    expect(l.unidade_id).toBeNull();
  });

  it("sem unidade_predial, encontra a unidade pelo apelido do cliente", () => {
    const [l] = previa(linha({ unidade_predial: "", cliente_v2: "CIM – Centro Integrado de Monitoramento" })).validas;
    expect(l.unidade_id).toBe("u-sede");
  });

  it("aponta unidade, categoria e contrato que nao batem, sem descartar as boas", () => {
    const r = previa(
      linha(),
      linha({ numero_v2: "2", unidade_predial: "Fórum Inexistente" }),
      linha({ numero_v2: "3", categoria: "Drone" }),
      linha({ numero_v2: "4", contrato: "25/2022" }),
      linha({ numero_v2: "31061" }),
    );
    expect(r.validas).toHaveLength(1);
    expect(r.erros.map((e) => [e.linha, e.motivos[0]])).toEqual([
      [3, 'unidade não encontrada: "Fórum Inexistente"'],
      [4, 'categoria não cadastrada: "Drone"'],
      [5, "contrato 25/2022 na linha difere do escolhido (115/2023)"],
      [6, "número repetido no arquivo"],
    ]);
  });
});

describe("destinoDaLinha", () => {
  it("cria, atualiza importado e nunca sobrescreve manual", () => {
    const existentes = new Map([["1", { origem: "V2/Movidesk" }], ["2", { origem: "Manual" }]]);
    expect(destinoDaLinha("1", existentes)).toBe("atualizar");
    expect(destinoDaLinha("2", existentes)).toBe("ignorar");
    expect(destinoDaLinha("3", existentes)).toBe("criar");
  });
});
