import { Fragment, useEffect, useMemo, useState } from "react";
import { getErrorMessage } from "@/lib/utils";
import { Building2, Plus, Trash2 } from "lucide-react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { PageHeader } from "@/components/PageHeader";
import { CrudTableLayout } from "@/components/CrudTableLayout";
import { AcoesLinha } from "@/components/admin/AcoesLinha";
import { usePainelHistorico } from "@/components/auditoria/usePainelHistorico";
import { SinalSeguranca } from "@/components/admin/SinalSeguranca";
import { comparaComarca, comparaTexto } from "@/lib/ordenacao";
import { SUB } from "@/components/admin/estilos";
import { ConfirmDelete } from "@/components/ConfirmDelete";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  type UnidadePredial, type IndicadorSeguranca,
  useUnidades, addUnidade, updateUnidade, removeUnidade,
} from "@/data/unidades";
import { useComarcas } from "@/data/api";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "@/hooks/use-toast";
import { SecaoFormulario as Section } from "@/components/admin/SecaoFormulario";

const schema = z.object({
  nome: z.string().trim().min(2, "Mínimo 2 caracteres").max(140),
  comarca_id: z.string().min(1, "Selecione a comarca"),
  endereco: z.string().trim().min(3).max(200),
  telefone: z.string().trim().max(30).optional().or(z.literal("")),
  responsavel_local: z.string().trim().min(2).max(120),
  responsavel_substituto: z.string().trim().max(120).optional().or(z.literal("")),
  // Tri-estado: null é "não informado", e é um valor válido — não campo vazio.
  possui_derso: z.boolean().nullable(),
  controle_acesso: z.boolean().nullable(),
  vigilancia_eletronica: z.boolean().nullable(),
  observacoes: z.string().max(2000).optional().or(z.literal("")),
  // Um nome por linha: cada sistema escreve a unidade de um jeito.
  apelidos: z.string().max(2000).optional().or(z.literal("")),
  lat: z.preprocess(
    (v) => {
      if (v === "" || v === null || v === undefined) return undefined;
      const n = Number(String(v).replace(",", "."));
      return isNaN(n) ? v : n;
    },
    z.number({ invalid_type_error: "Latitude inválida" }).min(-90).max(90).optional(),
  ),
  lng: z.preprocess(
    (v) => {
      if (v === "" || v === null || v === undefined) return undefined;
      const n = Number(String(v).replace(",", "."));
      return isNaN(n) ? v : n;
    },
    z.number({ invalid_type_error: "Longitude inválida" }).min(-180).max(180).optional(),
  ),
});
type FormData = z.infer<typeof schema>;

const defaults: FormData = {
  nome: "", comarca_id: "", endereco: "", telefone: "",
  responsavel_local: "", responsavel_substituto: "",
  // Unidade nova nasce sem resposta: quem cadastra precisa afirmar, nao herdar um "nao".
  possui_derso: null, controle_acesso: null, vigilancia_eletronica: null,
  observacoes: "", apelidos: "", lat: undefined, lng: undefined,
};

export default function UnidadesPage() {
  const { isOperador, podeEditar, podeExcluir } = useAuth();
  const historicoAuditoria = usePainelHistorico();
  const podeGravar = podeEditar("unidades");
  const podeApagar = podeExcluir("unidades"); // RLS: exclusao de unidade e so do admin
  const items = useUnidades();
  const { data: comarcas = [] } = useComarcas();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<UnidadePredial | null>(null);
  const [deleting, setDeleting] = useState<UnidadePredial | null>(null);

  useEffect(() => { document.title = "Unidades Prediais | COSEPH TJRO"; }, []);

  const form = useForm<FormData>({ resolver: zodResolver(schema), defaultValues: defaults });

  // A coluna de ações só existe com permissão: a faixa de grupo acompanha.
  const colunas = podeGravar || podeApagar ? 5 : 4;

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return items
      .filter((u) =>
        u.nome.toLowerCase().includes(q) ||
        u.comarca_nome.toLowerCase().includes(q) ||
        u.endereco.toLowerCase().includes(q) ||
        u.responsavel_local.toLowerCase().includes(q),
      )
      // Porto Velho abre a lista; demais comarcas em ordem alfabética e, dentro
      // de cada uma, as unidades por nome.
      .sort((a, b) =>
        comparaComarca(a.comarca_nome, b.comarca_nome) || comparaTexto(a.nome, b.nome),
      );
  }, [items, search]);

  const openCreate = () => {
    setEditing(null);
    form.reset(defaults);
    setOpen(true);
  };
  const openEdit = (u: UnidadePredial) => {
    setEditing(u);
    form.reset({
      nome: u.nome,
      comarca_id: u.comarca_id ?? "",
      endereco: u.endereco,
      telefone: u.telefone,
      responsavel_local: u.responsavel_local,
      responsavel_substituto: u.responsavel_substituto,
      possui_derso: u.possui_derso,
      controle_acesso: u.controle_acesso,
      vigilancia_eletronica: u.vigilancia_eletronica,
      observacoes: u.observacoes,
      apelidos: u.apelidos.join("\n"),
      lat: u.lat ?? undefined,
      lng: u.lng ?? undefined,
    });
    setOpen(true);
  };

  const onSubmit = async (data: FormData) => {
    const payload: Omit<UnidadePredial, "id" | "comarca_nome"> = {
      nome: data.nome,
      comarca_id: data.comarca_id || null,
      endereco: data.endereco,
      telefone: data.telefone ?? "",
      responsavel_local: data.responsavel_local,
      responsavel_substituto: data.responsavel_substituto ?? "",
      possui_derso: data.possui_derso,
      controle_acesso: data.controle_acesso,
      vigilancia_eletronica: data.vigilancia_eletronica,
      observacoes: data.observacoes ?? "",
      apelidos: (data.apelidos ?? "").split("\n").map((s) => s.trim()).filter(Boolean),
      lat: data.lat ?? null,
      lng: data.lng ?? null,
    };
    try {
      if (editing) {
        await updateUnidade(editing.id, payload);
        toast({ title: "Unidade atualizada" });
      } else {
        await addUnidade(payload);
        toast({ title: "Unidade cadastrada" });
      }
      setOpen(false);
    } catch (e) {
      toast({ title: "Erro ao salvar", description: getErrorMessage(e), variant: "destructive" });
    }
  };

  return (
    <div>
      <PageHeader
        eyebrow="Cadastro"
        title="Unidades Prediais"
        description="Gestão das edificações sob responsabilidade do TJRO."
        actions={podeGravar ? <Button size="sm" onClick={openCreate}><Plus className="mr-1 h-4 w-4" />Nova unidade</Button> : undefined}
      />

      <CrudTableLayout
        search={search} onSearchChange={setSearch}
        placeholder="Buscar por nome, comarca, endereço ou responsável..."
        count={filtered.length}
      >
        {filtered.length === 0 ? (
          <EmptyState icon={Building2} title="Nenhuma unidade encontrada" description="Ajuste a busca ou cadastre uma nova unidade." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="border-b border-border hover:bg-transparent">
                <TableHead>Unidade</TableHead>
                <TableHead>Responsável</TableHead>
                <TableHead className="text-right">Telefone</TableHead>
                <TableHead>Segurança</TableHead>
                {(podeGravar || podeApagar) && <TableHead className="w-[64px]" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((u, i) => {
                const abreGrupo = i === 0 || filtered[i - 1].comarca_nome !== u.comarca_nome;
                const naComarca = filtered.filter((x) => x.comarca_nome === u.comarca_nome).length;
                return (
                <Fragment key={u.id}>
                {abreGrupo && (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={colunas} className="border-y border-border bg-muted/40 py-1">
                      <span className="text-[10px] font-medium uppercase tracking-[0.14em] text-foreground/70">
                        {u.comarca_nome || "Sem comarca vinculada"}
                      </span>
                      <span className="ml-2 text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                        {naComarca} {naComarca === 1 ? "unidade" : "unidades"}
                      </span>
                    </TableCell>
                  </TableRow>
                )}
                <TableRow>
                  {/* Nome é o protagonista da linha; o endereço vira apoio. */}
                  <TableCell>
                    <span className="font-medium text-foreground">{u.nome}</span>
                    {u.endereco && <p className={SUB}>{u.endereco}</p>}
                  </TableCell>
                  {/* Titular e substituto ocupavam duas colunas: viram uma, empilhados. */}
                  <TableCell>
                    <span className="text-foreground/90">{u.responsavel_local || "—"}</span>
                    {u.responsavel_substituto && <p className={SUB}>Subst.: {u.responsavel_substituto}</p>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {u.telefone || "—"}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      <SinalSeguranca label="DERSO" ativo={u.possui_derso} />
                      <SinalSeguranca label="Acesso" ativo={u.controle_acesso} tituloInativo="Sem controle de acesso" />
                      <SinalSeguranca label="CFTV" ativo={u.vigilancia_eletronica} tituloInativo="Sem vigilância eletrônica" />
                    </div>
                  </TableCell>
                  {(podeGravar || podeApagar) && (
                    <TableCell className="text-right">
                      <AcoesLinha
                        rotulo={u.nome}
                        onEditar={podeGravar ? () => openEdit(u) : undefined}
                        onExcluir={podeApagar ? () => setDeleting(u) : undefined}
                        onHistorico={historicoAuditoria.acao("unidades", u.id, u.nome)}
                      />
                    </TableCell>
                  )}
                </TableRow>
                </Fragment>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CrudTableLayout>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? "Editar unidade predial" : "Nova unidade predial"}</DialogTitle>
          </DialogHeader>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4" noValidate>

            <Section title="Identificação">
              <Field label="Nome da unidade" error={form.formState.errors.nome?.message}>
                <Input {...form.register("nome")} placeholder="Ex.: Fórum Geral de Porto Velho" />
              </Field>
              <Field label="Comarca" error={form.formState.errors.comarca_id?.message}>
                <Select
                  value={form.watch("comarca_id")}
                  onValueChange={(v) => form.setValue("comarca_id", v, { shouldValidate: true })}
                >
                  <SelectTrigger><SelectValue placeholder="Selecione..." /></SelectTrigger>
                  <SelectContent>
                    {comarcas.map((c) => <SelectItem key={c.id} value={c.id}>{c.nome}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
            </Section>

            <Section title="Localização e contato">
              <Field label="Endereço" error={form.formState.errors.endereco?.message}>
                <Input {...form.register("endereco")} placeholder="Rua, número — bairro" />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Responsável local" error={form.formState.errors.responsavel_local?.message}>
                  <Input {...form.register("responsavel_local")} />
                </Field>
                <Field label="Responsável substituto">
                  <Input {...form.register("responsavel_substituto")} />
                </Field>
              </div>
              <Field label="Telefone">
                <Input {...form.register("telefone")} placeholder="(69) 0000-0000" />
              </Field>
            </Section>

            <Section title="Coordenadas geográficas (para o mapa)">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Latitude" error={form.formState.errors.lat?.message}>
                  <Input type="text" inputMode="decimal" {...form.register("lat")} placeholder="Ex.: -8.7619" />
                </Field>
                <Field label="Longitude" error={form.formState.errors.lng?.message}>
                  <Input type="text" inputMode="decimal" {...form.register("lng")} placeholder="Ex.: -63.9039" />
                </Field>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Deixe em branco se ainda não souber. Pode preencher depois.
              </p>
            </Section>

            <Section title="Segurança">
              <div className="grid gap-3 sm:grid-cols-3">
                <ToggleField label="Possui DERSO" value={form.watch("possui_derso")} onChange={(v) => form.setValue("possui_derso", v)} />
                <ToggleField label="Controle de acesso" value={form.watch("controle_acesso")} onChange={(v) => form.setValue("controle_acesso", v)} />
                <ToggleField label="Vigilância eletrônica" value={form.watch("vigilancia_eletronica")} onChange={(v) => form.setValue("vigilancia_eletronica", v)} />
              </div>
            </Section>

            <Field label="Observações">
              <Textarea rows={3} {...form.register("observacoes")} placeholder="Informações complementares..." />
            </Field>

            <Field label="Nomes em outros sistemas">
              <Textarea
                rows={2} {...form.register("apelidos")}
                placeholder="Um por linha. Ex.: o nome do cliente na V2/Movidesk — usado para reconhecer a unidade na importação de chamados."
              />
            </Field>

            <DialogFooter className="gap-2 sm:justify-between">
              <div>
                {editing && podeApagar && (
                  <Button
                    type="button"
                    variant="ghost"
                    className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                    onClick={() => {
                      setOpen(false);
                      setDeleting(editing);
                    }}
                  >
                    <Trash2 className="mr-1 h-4 w-4" />Excluir
                  </Button>
                )}
              </div>
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancelar</Button>
                <Button type="submit">{editing ? "Salvar alterações" : "Cadastrar"}</Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {historicoAuditoria.painel}

      <ConfirmDelete
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await removeUnidade(deleting.id);
            toast({ title: "Unidade excluída" });
          } catch (e) {
            toast({ title: "Erro ao excluir", description: getErrorMessage(e), variant: "destructive" });
          }
          setDeleting(null);
        }}
        description={deleting ? `Excluir a unidade "${deleting.nome}"?` : undefined}
      />
    </div>
  );
}

function Field({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">{label}</Label>
      {children}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

/**
 * Indicador de segurança em três estados. Substituiu um `Switch`, que só sabia
 * dizer sim/não e obrigava toda unidade nova a nascer com "não" — o que o mapa
 * lia como cobertura zero e pintava a comarca de vermelho sem ninguém ter
 * afirmado nada. "Não informado" agora é uma resposta possível, e visível.
 */
function ToggleField({
  label, value, onChange,
}: {
  label: string;
  value: IndicadorSeguranca;
  onChange: (v: IndicadorSeguranca) => void;
}) {
  const opcoes: { rotulo: string; valor: IndicadorSeguranca; ativo: string }[] = [
    { rotulo: "Sim",           valor: true,  ativo: "bg-adequate/15 text-adequate border-adequate/40" },
    { rotulo: "Não",           valor: false, ativo: "bg-muted text-foreground border-border" },
    { rotulo: "Não informado", valor: null,  ativo: "bg-transparent text-muted-foreground border-dashed border-muted-foreground/50" },
  ];

  return (
    <div className="space-y-1.5 rounded-md border border-border bg-card px-3 py-2">
      <Label className="text-xs">{label}</Label>
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={label}>
        {opcoes.map((o) => {
          const selecionado = value === o.valor;
          return (
            <button
              key={o.rotulo}
              type="button"
              role="radio"
              aria-checked={selecionado}
              onClick={() => onChange(o.valor)}
              className={`rounded border px-2 py-0.5 text-[11px] transition-colors ${
                selecionado
                  ? o.ativo
                  : "border-border bg-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {o.rotulo}
            </button>
          );
        })}
      </div>
    </div>
  );
}

