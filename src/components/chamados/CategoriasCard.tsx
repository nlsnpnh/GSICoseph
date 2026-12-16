import { useState } from "react";
import { Plus, Tags } from "lucide-react";
import { getErrorMessage } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { FioAcento } from "@/components/admin/FioAcento";
import { addCategoria, updateCategoria, useCategorias, type CategoriaChamado } from "@/data/categorias";
import { toast } from "@/hooks/use-toast";

// Cadastro de categorias de chamado (so admin, como a tela que o abriga).
// Nao ha excluir: categoria em uso e desativada, e os chamados antigos
// continuam com ela. Renomear propaga para os chamados (FK em cascata).

function LinhaCategoria({ c }: { c: CategoriaChamado }) {
  const [nome, setNome] = useState(c.nome);

  const salvar = async (patch: Partial<CategoriaChamado>) => {
    try {
      await updateCategoria(c.id, patch);
      toast({ title: "Categoria atualizada" });
    } catch (e) {
      setNome(c.nome);
      toast({ title: "Erro ao salvar", description: getErrorMessage(e), variant: "destructive" });
    }
  };

  return (
    <TableRow>
      <TableCell>
        <Input
          value={nome} onChange={(e) => setNome(e.target.value)} className="h-8 text-xs"
          onBlur={() => nome.trim() && nome.trim() !== c.nome && salvar({ nome })}
        />
      </TableCell>
      <TableCell className="w-[110px]">
        <Input
          type="number" defaultValue={c.ordem} className="h-8 text-xs tabular-nums"
          onBlur={(e) => Number(e.target.value) !== c.ordem && salvar({ ordem: Number(e.target.value) || 0 })}
        />
      </TableCell>
      <TableCell className="w-[120px]">
        <div className="flex items-center gap-2">
          <Switch checked={c.ativo} onCheckedChange={(v) => salvar({ ativo: v })} />
          {!c.ativo && <Badge variant="outline" className="text-[10px]">inativa</Badge>}
        </div>
      </TableCell>
    </TableRow>
  );
}

export function CategoriasCard() {
  const categorias = useCategorias();
  const [nova, setNova] = useState("");

  const incluir = async () => {
    if (!nova.trim()) return;
    try {
      // Entra antes de "Outros" (ordem 999), que fica sempre por último.
      const maior = Math.max(0, ...categorias.filter((c) => c.ordem < 999).map((c) => c.ordem));
      await addCategoria(nova, maior + 10);
      setNova("");
      toast({ title: "Categoria incluída" });
    } catch (e) {
      toast({ title: "Erro ao incluir", description: getErrorMessage(e), variant: "destructive" });
    }
  };

  return (
    <Card className="mt-4 overflow-hidden border-border/80 shadow-sm">
      <FioAcento />
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Tags className="h-4 w-4" /> Categorias de chamado
        </CardTitle>
        <CardDescription>
          Inclua, renomeie (vale também para os chamados já abertos) ou desative. Categoria
          inativa sai do "Novo chamado", mas continua nos chamados antigos e nos filtros.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex gap-2">
          <Input
            value={nova} onChange={(e) => setNova(e.target.value)} placeholder="Nova categoria"
            className="max-w-sm" onKeyDown={(e) => e.key === "Enter" && incluir()}
          />
          <Button onClick={incluir} disabled={!nova.trim()}>
            <Plus className="mr-1 h-4 w-4" />Incluir
          </Button>
        </div>
        <div className="max-h-[420px] overflow-auto rounded-md border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nome</TableHead>
                <TableHead>Ordem</TableHead>
                <TableHead>Ativa</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {/* key inclui o nome: renomeada fora daqui, a linha remonta com o valor novo. */}
              {categorias.map((c) => <LinhaCategoria key={`${c.id}-${c.nome}`} c={c} />)}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}
