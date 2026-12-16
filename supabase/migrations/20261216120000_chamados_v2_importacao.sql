-- =====================================================================
-- Chamados da V2 Integradora (Movidesk)
--
-- Prepara a Central de Chamados para receber os chamados que a V2 registra
-- no Movidesk e importar o histórico em lote:
--   1. categorias passam a ser cadastro (tabela), não lista no código;
--   2. o chamado ganha origem, justificativa, a marca "geral" e a marca de
--      data de abertura estimada;
--   3. o número passa a ser único POR CONTRATO;
--   4. o chamado geral (todas as unidades) é lido por todos e só
--      Admin/Gestor o movimentam;
--   5. o contrato diz se recebe chamados e guarda o prazo por prioridade;
--   6. a unidade guarda os nomes que outros sistemas usam para ela;
--   7. a importação é feita por uma função única, só para admin, e cada
--      lote fica registrado (e auditado) em `chamado_importacoes`;
--   8. correções de cadastro apontadas na conferência com a V2.
--
-- Nada é apagado. Roda numa transação só.
-- =====================================================================

BEGIN;

-- ── 1. Categorias como cadastro ─────────────────────────────────────
CREATE TABLE public.chamado_categorias (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  nome       TEXT        NOT NULL UNIQUE CHECK (btrim(nome) <> ''),
  ativo      BOOLEAN     NOT NULL DEFAULT true,
  ordem      INTEGER     NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER chamado_categorias_updated_at
  BEFORE UPDATE ON public.chamado_categorias
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

INSERT INTO public.chamado_categorias (nome, ordem) VALUES
  ('Alarme', 10), ('Botão de Pânico', 20), ('Catraca', 30), ('Câmera', 40),
  ('Computador Cadastramento', 50), ('Computador Monitoramento', 60),
  ('Controle de Acesso', 70), ('Corneta', 80), ('PABX e Acessórios', 90),
  ('Porta giratória / Pórtico detector', 100), ('Portão', 110),
  ('Preventiva', 120), ('Raio X', 130), ('Reconhecimento Facial', 140),
  ('Rede', 150), ('RFID', 160), ('Servidor', 170), ('Sirene', 180),
  ('Software', 190), ('Videowall', 200), ('Vídeo Porteiro', 210),
  ('Outros', 999)
ON CONFLICT (nome) DO NOTHING;

-- Categoria que já esteja em algum chamado e fora da lista entra no cadastro,
-- senão a FK abaixo recusaria a migration.
INSERT INTO public.chamado_categorias (nome, ordem)
SELECT DISTINCT categoria, 900 FROM public.chamados
 WHERE categoria IS NOT NULL
ON CONFLICT (nome) DO NOTHING;

-- Renomear a categoria renomeia nos chamados (ON UPDATE CASCADE). Excluir
-- não é oferecido: a categoria em uso é desativada, e o histórico fica.
ALTER TABLE public.chamados
  ADD CONSTRAINT chamados_categoria_fkey
  FOREIGN KEY (categoria) REFERENCES public.chamado_categorias(nome)
  ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE public.chamado_categorias ENABLE ROW LEVEL SECURITY;

CREATE POLICY "chamado_categorias: select" ON public.chamado_categorias
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "chamado_categorias: insert" ON public.chamado_categorias
  FOR INSERT TO authenticated WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE POLICY "chamado_categorias: update" ON public.chamado_categorias
  FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- ── 2. Campos novos do chamado ──────────────────────────────────────
ALTER TABLE public.chamados
  ADD COLUMN origem TEXT NOT NULL DEFAULT 'Manual'
    CHECK (origem IN ('Manual', 'V2/Movidesk')),
  -- Por que o chamado foi cancelado. Antes ia só para a linha do tempo.
  ADD COLUMN justificativa TEXT,
  -- Chamado que vale para todas as unidades (ex.: sistema lento em todas
  -- as comarcas). Não tem unidade.
  ADD COLUMN geral BOOLEAN NOT NULL DEFAULT false,
  -- A exportação da V2 traz só a data da última ação. Quando a abertura é
  -- deduzida dela, o chamado fica marcado e sai das médias de atendimento e
  -- do SLA — senão todo chamado importado mostraria atendimento em 0 dia.
  ADD COLUMN data_abertura_estimada BOOLEAN NOT NULL DEFAULT false,
  -- Nome do cliente no sistema de origem (ex.: "CIM - CENTRO INTEGRADO DE
  -- MONITORAMENTO"), para rastrear de onde veio o chamado importado.
  ADD COLUMN cliente_origem TEXT;

ALTER TABLE public.chamados ALTER COLUMN unidade_id DROP NOT NULL;
ALTER TABLE public.chamados
  ADD CONSTRAINT chamados_unidade_ou_geral CHECK (
    (geral AND unidade_id IS NULL) OR (NOT geral AND unidade_id IS NOT NULL)
  );

-- ── 3. Número único por contrato ────────────────────────────────────
-- O número vem do sistema do prestador; dois prestadores podem usar o mesmo.
ALTER TABLE public.chamados DROP CONSTRAINT chamados_numero_key;
ALTER TABLE public.chamados
  ADD CONSTRAINT chamados_contrato_numero_key UNIQUE (contrato_id, numero);

CREATE INDEX idx_chamados_origem ON public.chamados(origem);

-- Campos que só Admin/Gestor alteram. A policy de UPDATE deixa o operador
-- movimentar o chamado da própria unidade; isto impede que ele reescreva a
-- data de abertura (que mede o SLA) ou mude o alcance do chamado.
-- Sem usuário (SQL Editor, service role) não há o que restringir.
CREATE FUNCTION public.chamados_campos_restritos()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_gestao BOOLEAN := auth.uid() IS NULL
    OR public.has_role(auth.uid(), 'admin')
    OR public.has_role(auth.uid(), 'gestor');
BEGIN
  IF v_gestao THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.aberto_em              := now();
    NEW.origem                 := 'Manual';
    NEW.data_abertura_estimada := false;
    RETURN NEW;
  END IF;

  IF NEW.aberto_em IS DISTINCT FROM OLD.aberto_em
     OR NEW.origem IS DISTINCT FROM OLD.origem
     OR NEW.geral  IS DISTINCT FROM OLD.geral
     OR NEW.data_abertura_estimada IS DISTINCT FROM OLD.data_abertura_estimada THEN
    RAISE EXCEPTION 'Só administrador ou gestor altera data de abertura, origem ou alcance do chamado.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER chamados_campos_restritos
  BEFORE INSERT OR UPDATE ON public.chamados
  FOR EACH ROW EXECUTE FUNCTION public.chamados_campos_restritos();

-- ── 4. Visibilidade: chamado geral é lido por todos ─────────────────
-- INSERT/UPDATE continuam como estão: para o operador exigem
-- unidade_id = a dele, o que um chamado geral (sem unidade) nunca atende.
DROP POLICY "chamados: select" ON public.chamados;
CREATE POLICY "chamados: select" ON public.chamados
  FOR SELECT TO authenticated USING (
    public.has_role(auth.uid(), 'admin')  OR
    public.has_role(auth.uid(), 'gestor') OR
    unidade_id = public.get_user_unidade_id() OR
    geral
  );

-- Eventos e anexos: ler acompanha a leitura do chamado; escrever exige poder
-- movimentá-lo. Antes as duas coisas eram a mesma — com o chamado geral
-- visível a todos, o operador passaria a comentar e anexar nele.
CREATE FUNCTION public.pode_movimentar_chamado(p_chamado UUID)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.chamados c
     WHERE c.id = p_chamado
       AND (public.has_role(auth.uid(), 'admin')
         OR public.has_role(auth.uid(), 'gestor')
         OR c.unidade_id = public.get_user_unidade_id())
  );
$$;
REVOKE EXECUTE ON FUNCTION public.pode_movimentar_chamado(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pode_movimentar_chamado(UUID) TO authenticated;

DROP POLICY "chamado_eventos: insert" ON public.chamado_eventos;
CREATE POLICY "chamado_eventos: insert" ON public.chamado_eventos
  FOR INSERT TO authenticated WITH CHECK (public.pode_movimentar_chamado(chamado_id));

DROP POLICY "chamado_anexos: insert" ON public.chamado_anexos;
CREATE POLICY "chamado_anexos: insert" ON public.chamado_anexos
  FOR INSERT TO authenticated WITH CHECK (public.pode_movimentar_chamado(chamado_id));

-- ── 5. Contrato: recebe chamados? prazo por prioridade ──────────────
ALTER TABLE public.contratos
  -- Contrato de mão de obra não atende chamado de equipamento.
  ADD COLUMN recebe_chamados BOOLEAN NOT NULL DEFAULT true,
  -- Prazo de atendimento em dias por prioridade: {"Baixa": 5, "Urgente": 1}.
  -- Prioridade ausente cai em `sla_dias`.
  ADD COLUMN sla_dias_prioridade JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(sla_dias_prioridade) = 'object');

UPDATE public.contratos
   SET recebe_chamados = false
 WHERE numero = '23/2024' AND empresa ILIKE 'AFS%';

-- ── 6. Unidade: nomes em outros sistemas ────────────────────────────
ALTER TABLE public.unidades ADD COLUMN apelidos TEXT[] NOT NULL DEFAULT '{}';

-- Nome do cliente na V2/Movidesk de cada unidade (correspondencia-unidades-
-- v2-coseph.csv). Comparação sem traço nem espaço, para casar antes e depois
-- da padronização de nomes logo abaixo.
WITH apelidos (unidade, nomes) AS (VALUES
  ('Fórum Geral Desembargador César Montenegro – Porto Velho – RO', ARRAY['FÓRUM GERAL DES. CESAR MONTENEGRO - PORTO VELHO']),
  ('Edifício Sede do PJRO – Porto Velho – RO', ARRAY['CIM - CENTRO INTEGRADO DE MONITORAMENTO', 'SEDE - PORTO VELHO']),
  ('Fórum Desembargador Sérgio Alberto Nogueira de Lima – Ji-Paraná – RO', ARRAY['JI PARANÁ - FÓRUM DES. SERGIO ALBERTO DE LIMA']),
  ('EMERON – Escola de Magistratura de Rondônia – Porto Velho – RO', ARRAY['EMERON - ESCOLA DE MAGISTRATURA - PORTO VELHO']),
  ('Fórum Jorge Gurgel do Amaral Neto – Buritis – RO', ARRAY['BURITIS - FORUM JORGE GURGEL DO AMARAL NETO']),
  ('Fórum Desembargador Leal Fagundes – Novo Fórum de Vilhena – RO', ARRAY['VILHENA - FÓRUM DES. LEAL FAGUNDES']),
  ('Fórum Juiz Edelçon Inocêncio - Ariquemes - RO', ARRAY['ARIQUEMES - FÓRUM JUIZ EDELÇON INOCÊNCIO']),
  ('Fórum Professor Pontes de Miranda – Presidente Médici – RO', ARRAY['PRESIDENTE MÉDICE - FÓRUM PONTES DE MIRANDA']),
  ('Fórum Ministro Victor Nunes Leal – Jaru – RO', ARRAY['JARU - FÓRUM VICTOR NUNES LEAL']),
  ('Fórum Sobral Pinto – Cerejeiras – RO', ARRAY['FÓRUM SOBRAL PINTO - CEREJEIRAS']),
  ('Fórum Anízio Garcia Martins – São Miguel do Guaporé – RO', ARRAY['SÃO MIGUEL - FÓRUM ANÍSIO GARCIA MARTINS']),
  ('Fórum de São Francisco do Guaporé – São Francisco do Guaporé – RO', ARRAY['SÃO FRANCISCO - FÓRUM MARCOS VINICIOS DE OLIVEIRA']),
  ('Fórum Juiz Eurico Soares Montenegro – Rolim de Moura – RO', ARRAY['ROLIM DE MOURA - FÓRUM JUIZ EURICO SOARES MONTENEGRO']),
  ('Fórum Ministro Hermes de Lima – Pimenta Bueno – RO', ARRAY['PIMENTA BUENO - FÓRUM DES. DARCI FERREIRA']),
  ('Centro de Apoio Logístico – Porto Velho - RO', ARRAY['PORTO VELHO - CENTRO DE APOIO LOGÍSTICO CAL']),
  ('Fórum Desembargador Cássio Rodolfo Sbarzi Guedes – Ouro Preto do Oeste – RO', ARRAY['OURO PRETO - FÓRUM DES. CASSIO RODOLFO SBARZI GUEDES']),
  ('Centro Cultural e Documentação Histórica – Porto Velho – RO', ARRAY['CCDH CENTRO CULTURAL E DOCUMENTAÇÃO HISTÓRICA (ANTIGO JIJ) - PORTO VELHO']),
  ('Antigo Centro Cultural e Documentação Histórica – Porto Velho – RO', ARRAY['CDH (ANTIGO CENTRO CULTURAL E DOCUMENTAÇÃO HISTÓRICA) - PORTO VELHO']),
  ('Secretaria de Gestão de Pessoas – Porto Velho – RO', ARRAY['SGP - SECRETARIA DE GESTÃO DE PESSOAS - PORTO VELHO']),
  ('Fórum Sebastião Souza Moura – Santa Luzia do Oeste – RO', ARRAY['SANTA LUZIA - FÓRUM SEBASTIÃO SOUZA MOURA']),
  ('Fórum Juiz José de Melo Silva – Nova Brasilândia – RO', ARRAY['NOVA BRASILÂNDIA - FÓRUM JUIZ JOSÉ DE MELO E SILVA']),
  ('Fórum Ministro Miguel Seabra Fagundes – Espigão do Oeste – RO', ARRAY['ESPIGÃO - FÓRUM MIN. MIGUEL SEABRA FAGUNDES']),
  ('Fórum Desembargador Aldo Alberto Castanheira Silva - Cacoal – RO', ARRAY['CACOAL - FÓRUM DES. ALDO ALBERTO CASTANHEIRA SILVA']),
  ('Anexo Administrativo – Porto Velho – RO', ARRAY['ANEXO ADMINISTRATIVO - PORTO VELHO']),
  ('Fórum Jurista Júlio Guimarães Lima – Alvorada do Oeste – RO', ARRAY['ALVORADA - FÓRUM JULIO GUIMARAES']),
  ('Fórum Susy Soares Silva Gomes – Costa Marques – RO', ARRAY['COSTA MARQUES - FÓRUM SUSY SOARES SILVA GOMES']),
  ('Fórum José Pedro do Couto – Machadinho do Oeste – RO', ARRAY['MACHADINHO - FÓRUM JOSÉ PEDRO DO COUTO']),
  ('Fórum Nelson Hungria – Guajará Mirim – RO', ARRAY['GUAJARÁ MIRIM - FORUM NELSON HUNGRIA']),
  ('Fórum Juiz Joel Quaresma Moura – Colorado do Oeste – RO', ARRAY['COLORADO - FÓRUM JUIZ JOEL QUARESMA MOURA']),
  ('Fórum Ministro Aliomar Baleeiro – Alta Floresta do Oeste - RO', ARRAY['ALTA FLORESTA - FÓRUM MIN. ALIOMAR BALEEIRO']),
  ('Fórum Digital – Mirante da Serra – RO', ARRAY['TJRO - FÓRUM DIGITAL DE MIRANTE DA SERRA']),
  ('Fórum Digital – Cujubim – RO', ARRAY['FÓRUM DIGITAL CUJUBIM']),
  ('Fórum Digital – Itapuã do Oeste – RO', ARRAY['FÓRUM DIGITAL ITAPUÃ DO OESTE']),
  ('Fórum Digital – Chupinguaia – RO', ARRAY['FÓRUM DIGITAL DE CHUPINGUAIA']),
  ('Fórum Digital – Alto Paraíso – RO', ARRAY['FÓRUM DIGITAL ALTO PARAÍSO']),
  ('Fórum Digital – Extrema – RO', ARRAY['TJRO - FÓRUM DIGITAL DE EXTREMA']),
  ('Fórum Digital – Monte Negro – RO', ARRAY['FÓRUM FIGITAL DE MONTE NEGRO']),
  ('Fórum Digital – Campo Novo de Rondônia – RO', ARRAY['FÓRUM DIGITAL DE CAMPO NOVO']),
  ('Fórum Digital – Candeias do Jamari – RO', ARRAY['FÓRUM DIGITAL CANDEIAS DO JAMARI'])
)
UPDATE public.unidades u
   SET apelidos = (SELECT array_agg(DISTINCT x) FROM unnest(u.apelidos || a.nomes) x)
  FROM apelidos a
 WHERE lower(regexp_replace(u.nome, '[\s\-–—]+', '', 'g'))
     = lower(regexp_replace(a.unidade, '[\s\-–—]+', '', 'g'));

-- ── 7. Correções de cadastro ────────────────────────────────────────
-- CEPs trocados (Ariquemes estava com o de Buritis; Jaru, com o de Vilhena).
UPDATE public.unidades SET endereco = replace(endereco, '76880-000', '76870-000')
 WHERE nome ILIKE '%Ariquemes%' AND endereco LIKE '%76880-000%';
UPDATE public.unidades SET endereco = replace(endereco, '76980-000', '76890-000')
 WHERE nome ILIKE '%Jaru%' AND endereco LIKE '%76980-000%';

UPDATE public.unidades SET responsavel_local = replace(responsavel_local, 'Oliveria', 'Oliveira')
 WHERE responsavel_local LIKE '%Oliveria%';

-- Traço separador padronizado em "–". Hífen colado (Guajará-Mirim) não muda.
UPDATE public.unidades SET nome = regexp_replace(nome, '\s+-\s+', ' – ', 'g')
 WHERE nome ~ '\s+-\s+';
UPDATE public.unidades SET nome = regexp_replace(nome, 'Guajará Mirim', 'Guajará-Mirim', 'g')
 WHERE nome LIKE '%Guajará Mirim%';

UPDATE public.servidores SET nome = 'Nilson Pinho' WHERE nome = 'NIlson Pinho';

-- ── 8. Registro das importações ─────────────────────────────────────
-- Uma linha por lote. A trilha de auditoria registra o INSERT com o autor,
-- então "quem importou, quando, quantas linhas e quantos erros" fica lá.
CREATE TABLE public.chamado_importacoes (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  importado_em  TIMESTAMPTZ NOT NULL DEFAULT now(),
  importado_por UUID        REFERENCES auth.users(id) ON DELETE SET NULL,
  arquivo       TEXT        NOT NULL,
  contrato_id   UUID        NOT NULL REFERENCES public.contratos(id) ON DELETE RESTRICT,
  linhas        INTEGER     NOT NULL,
  criados       INTEGER     NOT NULL,
  atualizados   INTEGER     NOT NULL,
  ignorados     INTEGER     NOT NULL,
  erros         INTEGER     NOT NULL,
  -- Rótulo legível na auditoria (auditoria_rotulo cai em `descricao`).
  descricao     TEXT        NOT NULL
);
ALTER TABLE public.chamado_importacoes ENABLE ROW LEVEL SECURITY;
CREATE POLICY "chamado_importacoes: select admin" ON public.chamado_importacoes
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));
-- Sem policy de escrita: só a função abaixo grava.

-- ── 9. Importação ───────────────────────────────────────────────────
-- Recebe as linhas JÁ validadas pela prévia da tela e grava tudo numa
-- transação. Chamado com o mesmo número no mesmo contrato é ATUALIZADO, e
-- só se também tiver vindo da V2: um chamado manual que por acaso tenha o
-- número nunca é sobrescrito — conta como ignorado.
--
-- Cada linha (jsonb): numero, unidade_id|null, geral, categoria, servico,
-- prioridade, assunto, descricao, solicitante_nome, responsavel_nome, status,
-- aberto_em, prazo|null, fechado_em|null, ultima_acao, data_abertura_estimada,
-- cliente_origem.
CREATE FUNCTION public.importar_chamados(
  p_arquivo     TEXT,
  p_contrato_id UUID,
  p_linhas      JSONB,
  p_erros       INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  l           JSONB;
  v_id        UUID;
  v_inserido  BOOLEAN;
  v_status    public.status_chamado;
  v_aberto    TIMESTAMPTZ;
  v_fechado   TIMESTAMPTZ;
  v_ultima    TIMESTAMPTZ;
  v_criados   INTEGER := 0;
  v_atual     INTEGER := 0;
  v_ignorados INTEGER := 0;
  v_autor     TEXT;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Só administrador importa chamados.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(p_linhas) <> 'array' THEN
    RAISE EXCEPTION 'Linhas da importação devem vir em lista.';
  END IF;

  v_autor := 'Importação V2/Movidesk (' || COALESCE(
    (SELECT nome_completo FROM public.profiles WHERE user_id = auth.uid()),
    (SELECT email FROM auth.users WHERE id = auth.uid()), 'admin') || ')';

  FOR l IN SELECT * FROM jsonb_array_elements(p_linhas) LOOP
    v_status  := (l->>'status')::public.status_chamado;
    v_aberto  := (l->>'aberto_em')::timestamptz;
    v_fechado := NULLIF(l->>'fechado_em', '')::timestamptz;
    v_ultima  := COALESCE(NULLIF(l->>'ultima_acao', '')::timestamptz, v_fechado, v_aberto);

    INSERT INTO public.chamados AS c (
      numero, contrato_id, unidade_id, geral, categoria, servico, prioridade,
      assunto, descricao, solicitante_nome, responsavel_nome, status,
      aberto_em, prazo, resolvido_em, fechado_em, data_abertura_estimada,
      origem, cliente_origem, criado_por
    ) VALUES (
      l->>'numero', p_contrato_id,
      NULLIF(l->>'unidade_id', '')::uuid, COALESCE((l->>'geral')::boolean, false),
      l->>'categoria', l->>'servico', (l->>'prioridade')::public.prioridade_chamado,
      l->>'assunto', l->>'descricao',
      NULLIF(l->>'solicitante_nome', ''), NULLIF(l->>'responsavel_nome', ''),
      v_status, v_aberto, NULLIF(l->>'prazo', '')::date,
      -- Resolvido ou fechado na V2 conta como resolvido na data do
      -- encerramento; sem isso o SLA não teria com o que comparar.
      CASE WHEN v_status IN ('Resolvido', 'Fechado') THEN v_fechado END,
      CASE WHEN v_status IN ('Fechado', 'Cancelado') THEN v_fechado END,
      COALESCE((l->>'data_abertura_estimada')::boolean, false),
      'V2/Movidesk', NULLIF(l->>'cliente_origem', ''), auth.uid()
    )
    ON CONFLICT (contrato_id, numero) DO UPDATE SET
      unidade_id             = EXCLUDED.unidade_id,
      geral                  = EXCLUDED.geral,
      categoria              = EXCLUDED.categoria,
      servico                = EXCLUDED.servico,
      prioridade             = EXCLUDED.prioridade,
      assunto                = EXCLUDED.assunto,
      descricao              = EXCLUDED.descricao,
      solicitante_nome       = EXCLUDED.solicitante_nome,
      responsavel_nome       = EXCLUDED.responsavel_nome,
      status                 = EXCLUDED.status,
      aberto_em              = EXCLUDED.aberto_em,
      prazo                  = EXCLUDED.prazo,
      resolvido_em           = EXCLUDED.resolvido_em,
      fechado_em             = EXCLUDED.fechado_em,
      data_abertura_estimada = EXCLUDED.data_abertura_estimada,
      cliente_origem         = EXCLUDED.cliente_origem
    WHERE c.origem = 'V2/Movidesk'
    RETURNING c.id, (xmax = 0) INTO v_id, v_inserido;

    IF v_id IS NULL THEN
      v_ignorados := v_ignorados + 1;
      CONTINUE;
    END IF;

    IF v_inserido THEN
      v_criados := v_criados + 1;
      -- A linha do tempo conta a história na data em que ela aconteceu, não
      -- na data da importação.
      INSERT INTO public.chamado_eventos (chamado_id, tipo, mensagem, status_anterior, status_novo, autor_id, autor_nome, criado_em)
      VALUES (v_id, 'Abertura', 'Chamado importado da V2/Movidesk (arquivo ' || p_arquivo || ').',
              NULL, 'Novo', auth.uid(), v_autor, v_aberto);
      IF v_status <> 'Novo' THEN
        INSERT INTO public.chamado_eventos (chamado_id, tipo, mensagem, status_anterior, status_novo, autor_id, autor_nome, criado_em)
        VALUES (v_id, CASE WHEN v_status = 'Fechado' THEN 'Fechamento' ELSE 'Status' END::public.tipo_evento_chamado,
                'Status na V2: ' || (l->>'status') || '.', 'Novo', v_status, auth.uid(), v_autor, v_ultima);
      END IF;
    ELSE
      v_atual := v_atual + 1;
    END IF;

    -- Por último: os eventos acima empurram a última movimentação para a data
    -- de cada um, e o que vale é a última ação registrada na V2.
    UPDATE public.chamados SET ultima_movimentacao = v_ultima WHERE id = v_id;
    v_id := NULL;
  END LOOP;

  INSERT INTO public.chamado_importacoes (
    importado_por, arquivo, contrato_id, linhas, criados, atualizados, ignorados, erros, descricao
  ) VALUES (
    auth.uid(), p_arquivo, p_contrato_id, jsonb_array_length(p_linhas) + p_erros,
    v_criados, v_atual, v_ignorados, p_erros,
    format('Importação V2/Movidesk · %s · %s criado(s), %s atualizado(s), %s ignorado(s), %s com erro',
           p_arquivo, v_criados, v_atual, v_ignorados, p_erros)
  );

  RETURN jsonb_build_object(
    'criados', v_criados, 'atualizados', v_atual,
    'ignorados', v_ignorados, 'erros', p_erros
  );
END;
$$;
REVOKE EXECUTE ON FUNCTION public.importar_chamados(TEXT, UUID, JSONB, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.importar_chamados(TEXT, UUID, JSONB, INTEGER) TO authenticated;

-- ── 10. Auditoria das tabelas novas ─────────────────────────────────
SELECT public.auditoria_ativar('chamado_categorias');
SELECT public.auditoria_ativar('chamado_importacoes');

COMMIT;
