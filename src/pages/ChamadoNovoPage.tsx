import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { ArrowLeft, Info } from "lucide-react";
import { getErrorMessage } from "@/lib/utils";
import { deDataHoraLocal, paraDataHoraLocal } from "@/lib/dates";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { FioAcento } from "@/components/admin/FioAcento";
import { SecaoFormulario as Section } from "@/components/admin/SecaoFormulario";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { useAuth } from "@/contexts/AuthContext";
import { useUnidades } from "@/data/unidades";
import { useContratos } from "@/data/contratos";
import { useServidores } from "@/data/servidores";
import { useCategoriasAtivas } from "@/data/categorias";
import {
  ORIGENS, PRIORIDADES, ROTULO_GERAL, SERVICOS, addChamado, calcPrazo,
  contratosParaChamado, empresaCurta, slaDaPrioridade,
} from "@/data/chamados";
import { fmtData } from "@/components/chamados/formatacao";
import { toast } from "@/hooks/use-toast";

const schema = z.object({
  numero: z.string().trim().max(40).optional().or(z.literal("")),
  geral: z.boolean(),
  unidade_id: z.string(),
  contrato_id: z.string().min(1, "Selecione o contrato"),
  // Texto livre com sugestoes: o gestor da unidade nem sempre e servidor
  // cadastrado nela, e o chamado precisa dizer quem pediu mesmo assim.
  solicitante_nome: z.string().trim().min(3, "Informe o solicitante").max(160),
  servico: z.string().min(1, "Selecione o serviço"),
  categoria: z.string().min(1, "Selecione a categoria"),
  assunto: z.string().trim().min(3, "Descreva o assunto (mín. 3 caracteres)").max(200),
  // Opcional: em branco, o assunto vira a descricao.
  descricao: z.string().trim().max(4000).optional().or(z.literal("")),
  prioridade: z.enum(PRIORIDADES),
  origem: z.enum(ORIGENS),
  aberto_em: z.string(),
  responsavel_nome: z.string().trim().max(160).optional().or(z.literal("")),
  tags: z.string().trim().max(200).optional().or(z.literal("")),
  cc: z.string().trim().max(400).optional().or(z.literal("")),
}).refine((d) => d.geral || d.unidade_id, {
  path: ["unidade_id"], message: "Selecione a unidade predial",
});
type FormData = z.infer<typeof schema>;

function Field({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">{label}</Label>
      {children}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

/** Lista separada por vírgula -> array, sem entradas vazias. */
const separarLista = (v: string | undefined) =>
  (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

export default function ChamadoNovoPage() {
  const navigate = useNavigate();
  const { user, isAdmin, isGestor, isOperador, unidadeId, podeEditar } = useAuth();
  const gestao = isAdmin || isGestor;
  const [salvando, setSalvando] = useState(false);

  const todasUnidades = useUnidades();
  const contratos = useContratos();
  const servidores = useServidores();
  const categorias = useCategoriasAtivas();

  const unidades = isOperador && unidadeId
    ? todasUnidades.filter((u) => u.id === unidadeId)
    : todasUnidades;

  const form = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: {
      numero: "",
      geral: false,
      // Operador só abre chamado na própria unidade: já vem preenchida.
      unidade_id: isOperador && unidadeId ? unidadeId : "",
      contrato_id: "", solicitante_nome: "", servico: "", categoria: "",
      assunto: "", descricao: "", prioridade: "Média", origem: "Manual",
      aberto_em: paraDataHoraLocal(),
      responsavel_nome: "", tags: "", cc: "",
    },
  });

  const geral = form.watch("geral");
  const unidadeEscolhida = form.watch("unidade_id");
  const contratoEscolhido = form.watch("contrato_id");
  const prioridade = form.watch("prioridade");
  const abertoEm = form.watch("aberto_em");
  const unidade = todasUnidades.find((u) => u.id === unidadeEscolhida) ?? null;

  // Contrato vencido e o de mão de obra não aparecem; o resto depende da
  // unidade (ou vale qualquer um, no chamado geral).
  const contratosDisponiveis = useMemo(
    () => contratosParaChamado(contratos, { unidadeId: unidadeEscolhida, geral }),
    [contratos, unidadeEscolhida, geral],
  );
  const contratosVencidosDaUnidade = useMemo(
    () => (unidadeEscolhida || geral)
      && contratos.some((c) => c.recebe_chamados && (geral || c.unidade_ids.includes(unidadeEscolhida)))
      && contratosDisponiveis.length === 0,
    [contratos, contratosDisponiveis, unidadeEscolhida, geral],
  );

  useEffect(() => {
    if (contratoEscolhido && !contratosDisponiveis.some((c) => c.id === contratoEscolhido)) {
      form.setValue("contrato_id", "");
    }
  }, [contratosDisponiveis, contratoEscolhido, form]);

  // Um único contrato possível já vem escolhido.
  useEffect(() => {
    if (!contratoEscolhido && contratosDisponiveis.length === 1) {
      form.setValue("contrato_id", contratosDisponiveis[0].id, { shouldValidate: true });
    }
  }, [contratosDisponiveis, contratoEscolhido, form]);

  const contrato = contratosDisponiveis.find((c) => c.id === contratoEscolhido) ?? null;

  // Solicitante: o gestor da unidade (responsável cadastrado em Unidades
  // Prediais) vem preenchido; as sugestões incluem o substituto e os
  // servidores lotados nela, e qualquer outro nome pode ser digitado.
  const sugestoesSolicitante = useMemo(() => {
    const nomes = [
      unidade?.responsavel_local,
      unidade?.responsavel_substituto,
      ...servidores.filter((s) => s.unidade_id === unidadeEscolhida).map((s) => s.nome),
    ].filter((n): n is string => Boolean(n?.trim()));
    return Array.from(new Set(nomes));
  }, [unidade, servidores, unidadeEscolhida]);

  useEffect(() => {
    form.setValue("solicitante_nome", unidade?.responsavel_local ?? "", { shouldValidate: false });
  }, [unidade, form]);

  useEffect(() => {
    if (geral) form.setValue("unidade_id", "");
  }, [geral, form]);

  const instanteAbertura = gestao ? deDataHoraLocal(abertoEm) : new Date().toISOString();
  const prazoPrevisto = contrato && instanteAbertura
    ? calcPrazo(instanteAbertura, slaDaPrioridade(contrato, prioridade))
    : "";
  const slaDias = slaDaPrioridade(contrato, prioridade);

  useEffect(() => { document.title = "Novo chamado | COSEPH TJRO"; }, []);

  if (!podeEditar("chamados", unidadeId)) {
    return (
      <div>
        <PageHeader eyebrow="Operação" title="Novo chamado" />
        <Card className="overflow-hidden border-border/80 shadow-sm">
          <FioAcento />
          <CardContent className="p-6 text-[13px] text-muted-foreground">
            Seu perfil não tem permissão para abrir chamados.
          </CardContent>
        </Card>
      </div>
    );
  }

  const onSubmit = async (d: FormData) => {
    setSalvando(true);
    try {
      // Vincula ao servidor quando o nome digitado é de um servidor da unidade.
      const servidor = servidores.find(
        (s) => s.unidade_id === d.unidade_id && s.nome.trim().toLowerCase() === d.solicitante_nome.trim().toLowerCase(),
      );
      const criado = await addChamado(
        {
          numero: d.numero,
          geral: d.geral,
          unidade_id: d.geral ? "" : d.unidade_id,
          contrato_id: d.contrato_id,
          solicitante_id: servidor?.id ?? null,
          solicitante_nome: d.solicitante_nome,
          responsavel_nome: d.responsavel_nome ?? "",
          servico: d.servico,
          categoria: d.categoria,
          assunto: d.assunto,
          descricao: d.descricao?.trim() || d.assunto,
          prioridade: d.prioridade,
          prazo: prazoPrevisto,
          tags: separarLista(d.tags),
          cc: separarLista(d.cc),
          // Data e origem só para admin/gestor; o banco ignora para operador.
          ...(gestao ? { aberto_em: instanteAbertura || undefined, origem: d.origem } : {}),
        },
        { id: user?.id ?? null, nome: d.solicitante_nome || user?.email || "Sistema" },
      );
      toast({ title: `Chamado ${criado.numero} aberto` });
      navigate(`/chamados/${criado.id}`);
    } catch (e) {
      toast({ title: "Erro ao abrir chamado", description: getErrorMessage(e), variant: "destructive" });
    } finally {
      setSalvando(false);
    }
  };

  const erros = form.formState.errors;
  const alvoEscolhido = geral || Boolean(unidadeEscolhida);

  return (
    <div>
      <PageHeader
        eyebrow="Operação"
        title="Novo chamado"
        description="O chamado nasce vinculado a uma unidade predial e a um contrato — escolha a unidade primeiro para ver os contratos aplicáveis."
        actions={
          <Button variant="outline" onClick={() => navigate("/chamados")}>
            <ArrowLeft className="mr-1 h-4 w-4" />Voltar
          </Button>
        }
      />

      <form onSubmit={form.handleSubmit(onSubmit)} className="max-w-4xl space-y-4">
        <Section title="Vínculo obrigatório">
          {gestao && (
            <label className="flex items-center gap-2 text-xs">
              <Checkbox
                checked={geral}
                onCheckedChange={(v) => form.setValue("geral", v === true, { shouldValidate: true })}
              />
              {ROTULO_GERAL} — visível a todas as unidades; só administração e gestão movimentam
            </label>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Unidade predial *" error={erros.unidade_id?.message}>
              <Select
                value={geral ? "" : unidadeEscolhida}
                onValueChange={(v) => form.setValue("unidade_id", v, { shouldValidate: true })}
                disabled={geral || (isOperador && Boolean(unidadeId))}
              >
                <SelectTrigger>
                  <SelectValue placeholder={geral ? ROTULO_GERAL : "Selecione a unidade"} />
                </SelectTrigger>
                <SelectContent>
                  {unidades.map((u) => (
                    <SelectItem key={u.id} value={u.id}>{u.nome}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <Field label="Contrato *" error={erros.contrato_id?.message}>
              <Select
                value={contratoEscolhido}
                onValueChange={(v) => form.setValue("contrato_id", v, { shouldValidate: true })}
                disabled={!alvoEscolhido}
              >
                <SelectTrigger>
                  <SelectValue placeholder={alvoEscolhido ? "Selecione o contrato" : "Escolha a unidade primeiro"} />
                </SelectTrigger>
                <SelectContent>
                  {contratosDisponiveis.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.numero} — {empresaCurta(c.empresa)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {alvoEscolhido && contratosDisponiveis.length === 0 && (
                <p className="text-xs text-destructive">
                  {contratosVencidosDaUnidade
                    ? "Os contratos desta unidade estão vencidos. Atualize a vigência em Contratos."
                    : "Nenhum contrato atende esta unidade. Cadastre o vínculo em Contratos."}
                </p>
              )}
            </Field>
          </div>

          {contrato && (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-md border border-border bg-card px-3 py-2 text-xs">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <Info className="h-3.5 w-3.5" />Dados carregados do contrato
              </span>
              <span><span className="text-muted-foreground">Empresa:</span> {contrato.empresa}</span>
              {contrato.fiscal && <span><span className="text-muted-foreground">Fiscal:</span> {contrato.fiscal}</span>}
              <span>
                <span className="text-muted-foreground">Prazo de atendimento ({prioridade}):</span>{" "}
                {slaDias
                  ? `${slaDias} dia(s) — vence em ${fmtData(prazoPrevisto)}`
                  : "não definido no contrato"}
              </span>
            </div>
          )}
        </Section>

        <Section title="Solicitação">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Solicitante *" error={erros.solicitante_nome?.message}>
              <Input
                {...form.register("solicitante_nome")}
                list="sugestoes-solicitante"
                placeholder={alvoEscolhido ? "Gestor da unidade ou outro servidor" : "Escolha a unidade primeiro"}
              />
              <datalist id="sugestoes-solicitante">
                {sugestoesSolicitante.map((n) => <option key={n} value={n} />)}
              </datalist>
              {unidade?.responsavel_local && (
                <p className="text-[11px] text-muted-foreground">
                  Gestor da unidade: {unidade.responsavel_local}. Pode trocar.
                </p>
              )}
            </Field>

            <Field label="Prioridade">
              <Select
                value={prioridade}
                onValueChange={(v) => form.setValue("prioridade", v as FormData["prioridade"])}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PRIORIDADES.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>

            <Field label="Serviço *" error={erros.servico?.message}>
              <Select
                value={form.watch("servico")}
                onValueChange={(v) => form.setValue("servico", v, { shouldValidate: true })}
              >
                <SelectTrigger><SelectValue placeholder="Selecione o serviço" /></SelectTrigger>
                <SelectContent>
                  {SERVICOS.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>

            <Field label="Categoria *" error={erros.categoria?.message}>
              <Select
                value={form.watch("categoria")}
                onValueChange={(v) => form.setValue("categoria", v, { shouldValidate: true })}
              >
                <SelectTrigger><SelectValue placeholder="Selecione a categoria" /></SelectTrigger>
                <SelectContent>
                  {categorias.map((c) => <SelectItem key={c.id} value={c.nome}>{c.nome}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
          </div>

          <Field label="Assunto *" error={erros.assunto?.message}>
            <Input {...form.register("assunto")} placeholder="Ex.: Porta da subestação não trava" />
          </Field>

          <Field label="Descrição / mensagem" error={erros.descricao?.message}>
            <Textarea
              {...form.register("descricao")} rows={6}
              placeholder="Descreva a ocorrência com o detalhe que o prestador precisa para atender. Em branco, vale o assunto."
            />
          </Field>
        </Section>

        <Section title="Complementos">
          <div className="grid gap-4 sm:grid-cols-2">
            {gestao && (
              <>
                <Field label="Data e hora de abertura">
                  <Input type="datetime-local" {...form.register("aberto_em")} />
                </Field>
                <Field label="Origem">
                  <Select
                    value={form.watch("origem")}
                    onValueChange={(v) => form.setValue("origem", v as FormData["origem"])}
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {ORIGENS.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
              </>
            )}
            <Field label="Responsável / prestador" error={erros.responsavel_nome?.message}>
              <Input {...form.register("responsavel_nome")} placeholder="Técnico do prestador, se já definido" />
            </Field>
            <Field label="Número do chamado" error={erros.numero?.message}>
              <Input {...form.register("numero")} placeholder="Em branco: gerado pelo sistema" />
            </Field>
            <Field label="Tags" error={erros.tags?.message}>
              <Input {...form.register("tags")} placeholder="Separadas por vírgula" />
            </Field>
            <Field label="CC" error={erros.cc?.message}>
              <Input {...form.register("cc")} placeholder="E-mails separados por vírgula" />
            </Field>
          </div>
          <p className="text-xs text-muted-foreground">
            Fotos e PDF do defeito são anexados na tela do chamado, logo depois de abri-lo.
          </p>
        </Section>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => navigate("/chamados")}>
            Cancelar
          </Button>
          <Button type="submit" disabled={salvando}>
            {salvando ? "Abrindo..." : "Abrir chamado"}
          </Button>
        </div>
      </form>
    </div>
  );
}
