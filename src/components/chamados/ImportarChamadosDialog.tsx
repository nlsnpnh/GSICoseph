import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, FileUp } from "lucide-react";
import { getErrorMessage } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { TYPO } from "@/lib/design-tokens";
import { formatarDataHora } from "@/lib/dates";
import { useUnidades } from "@/data/unidades";
import { useContratos } from "@/data/contratos";
import { useCategorias } from "@/data/categorias";
import {
  ROTULO_GERAL, contratosParaChamado, empresaCurta, importarChamados, useChamados,
} from "@/data/chamados";
import { toast } from "@/hooks/use-toast";
import {
  destinoDaLinha, lerCSV, montarPrevia, type Destino, type Previa,
} from "./importacao";

// =====================================================================
// Importacao de chamados da V2/Movidesk (so admin). Dois passos: a previa
// le o arquivo e casa cada linha com os cadastros existentes SEM gravar
// nada; so o "Importar" manda as linhas validas para o banco.
// =====================================================================

const ROTULO_DESTINO: Record<Destino, string> = {
  criar: "Novo",
  atualizar: "Atualiza",
  ignorar: "Ignorado (nº de chamado manual)",
};

export function ImportarChamadosDialog({
  open, onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const unidades = useUnidades();
  const contratos = useContratos();
  const categorias = useCategorias();
  const chamados = useChamados();

  // Mesmos contratos do "Novo chamado": recebem chamado e nao estao vencidos.
  const candidatos = useMemo(
    () => contratosParaChamado(contratos, { unidadeId: "", geral: true }),
    [contratos],
  );
  // Sugere o contrato da V2 que atende mais unidades (hoje, o 115/2023).
  const sugerido = useMemo(
    () => [...candidatos]
      .filter((c) => /V2/i.test(c.empresa))
      .sort((a, b) => b.unidade_ids.length - a.unidade_ids.length)[0],
    [candidatos],
  );

  const [contratoId, setContratoId] = useState("");
  const [arquivo, setArquivo] = useState<{ nome: string; texto: string } | null>(null);
  const [gravando, setGravando] = useState(false);

  const contrato = candidatos.find((c) => c.id === (contratoId || sugerido?.id)) ?? null;
  const nomeUnidade = useMemo(() => {
    const mapa = new Map(unidades.map((u) => [u.id, u.nome]));
    return (id: string | null) => (id ? mapa.get(id) ?? "—" : ROTULO_GERAL);
  }, [unidades]);

  const previa: Previa | null = useMemo(() => {
    if (!arquivo || !contrato) return null;
    return montarPrevia(lerCSV(arquivo.texto), {
      unidades,
      categorias: categorias.map((c) => c.nome),
      contrato,
    });
  }, [arquivo, contrato, unidades, categorias]);

  // Numeros que o contrato ja tem: decide se a linha cria, atualiza ou e ignorada.
  const existentes = useMemo(
    () => new Map(
      chamados.filter((c) => c.contrato_id === contrato?.id).map((c) => [c.numero, { origem: c.origem }]),
    ),
    [chamados, contrato],
  );

  const destinos = useMemo(() => {
    const cont: Record<Destino, number> = { criar: 0, atualizar: 0, ignorar: 0 };
    previa?.validas.forEach((l) => { cont[destinoDaLinha(l.numero, existentes)] += 1; });
    return cont;
  }, [previa, existentes]);

  const estimadas = previa?.validas.filter((l) => l.data_abertura_estimada).length ?? 0;

  const lerArquivo = (f: File | undefined) => {
    if (!f) return;
    const leitor = new FileReader();
    leitor.onload = () => setArquivo({ nome: f.name, texto: String(leitor.result ?? "") });
    leitor.onerror = () => toast({ title: "Não foi possível ler o arquivo", variant: "destructive" });
    leitor.readAsText(f, "utf-8");
  };

  const fechar = () => {
    setArquivo(null);
    setContratoId("");
    onOpenChange(false);
  };

  const importar = async () => {
    if (!previa || !contrato || !arquivo) return;
    setGravando(true);
    try {
      // `linha` e so da previa; o banco recebe o resto.
      const linhas = previa.validas.map(({ linha: _linha, ...resto }) => resto);
      const r = await importarChamados(arquivo.nome, contrato.id, linhas, previa.erros.length);
      toast({
        title: "Importação concluída",
        description: `${r.criados} criado(s), ${r.atualizados} atualizado(s), ${r.ignorados} ignorado(s), ${r.erros} com erro.`,
      });
      fechar();
    } catch (e) {
      toast({ title: "Erro na importação", description: getErrorMessage(e), variant: "destructive" });
    } finally {
      setGravando(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(true) : fechar())}>
      <DialogContent className="max-w-5xl">
        <DialogHeader>
          <DialogTitle>Importar chamados (CSV)</DialogTitle>
          <DialogDescription>
            Arquivo da V2/Movidesk, separado por ponto e vírgula, em UTF-8. Nada é gravado
            antes de você conferir a prévia e confirmar.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label className="text-xs">Contrato dos chamados *</Label>
            <Select value={contrato?.id ?? ""} onValueChange={setContratoId}>
              <SelectTrigger><SelectValue placeholder="Selecione o contrato" /></SelectTrigger>
              <SelectContent>
                {candidatos.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.numero} — {empresaCurta(c.empresa)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Arquivo *</Label>
            <Input type="file" accept=".csv,text/csv" onChange={(e) => lerArquivo(e.target.files?.[0])} />
          </div>
        </div>

        {previa && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge variant="outline" className="gap-1">
                <CheckCircle2 className="h-3.5 w-3.5 text-adequate" />
                {previa.validas.length} linha(s) OK
              </Badge>
              <Badge variant="outline">{destinos.criar} novo(s)</Badge>
              <Badge variant="outline">{destinos.atualizar} atualiza(m)</Badge>
              {destinos.ignorar > 0 && <Badge variant="outline">{destinos.ignorar} ignorado(s)</Badge>}
              <Badge variant="outline" className={previa.erros.length ? "gap-1 text-critical" : "gap-1"}>
                <AlertTriangle className="h-3.5 w-3.5" />{previa.erros.length} com erro
              </Badge>
            </div>

            {estimadas > 0 && (
              <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                {estimadas} linha(s) sem data de abertura: entram com a data da última ação e ficam
                marcadas como <strong>abertura estimada</strong> — fora do tempo médio e do SLA. Ao
                reimportar com a data real, o chamado é atualizado e a marca sai.
              </p>
            )}

            {previa.erros.length > 0 && (
              <div className="max-h-48 overflow-auto rounded-md border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[70px]">Linha</TableHead>
                      <TableHead className="w-[90px]">Número</TableHead>
                      <TableHead>Problema</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {previa.erros.map((e) => (
                      <TableRow key={e.linha}>
                        <TableCell className={TYPO.num}>{e.linha}</TableCell>
                        <TableCell className={TYPO.num}>{e.numero || "—"}</TableCell>
                        <TableCell className={`${TYPO.cell} text-critical`}>{e.motivos.join("; ")}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            {previa.validas.length > 0 && (
              <div className="max-h-72 overflow-auto rounded-md border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[80px]">Número</TableHead>
                      <TableHead>Unidade</TableHead>
                      <TableHead>Categoria</TableHead>
                      <TableHead>Assunto</TableHead>
                      <TableHead>Técnico</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Abertura</TableHead>
                      <TableHead>Situação</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {previa.validas.map((l) => (
                      <TableRow key={l.linha}>
                        <TableCell className={TYPO.num}>{l.numero}</TableCell>
                        <TableCell className={TYPO.cell}>
                          <span className="block max-w-[200px] truncate">{nomeUnidade(l.unidade_id)}</span>
                        </TableCell>
                        <TableCell className={TYPO.cell}>{l.categoria}</TableCell>
                        <TableCell className={TYPO.cell}>
                          <span className="block max-w-[220px] truncate">{l.assunto}</span>
                        </TableCell>
                        <TableCell className={TYPO.cell}>{l.responsavel_nome || "—"}</TableCell>
                        <TableCell className={TYPO.cell}>{l.status}</TableCell>
                        <TableCell className={`${TYPO.num} whitespace-nowrap`}>
                          {formatarDataHora(l.aberto_em)}{l.data_abertura_estimada && " *"}
                        </TableCell>
                        <TableCell className={TYPO.cell}>{ROTULO_DESTINO[destinoDaLinha(l.numero, existentes)]}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={fechar}>Cancelar</Button>
          <Button onClick={importar} disabled={!previa || previa.validas.length === 0 || gravando}>
            <FileUp className="mr-1 h-4 w-4" />
            {gravando ? "Importando..." : `Importar ${previa?.validas.length ?? 0} chamado(s)`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
