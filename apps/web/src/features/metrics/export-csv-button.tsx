import { useMutation } from '@tanstack/react-query';
import { Download, Loader } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { metricsApi, type MetricsExportFilters } from './metrics-api';
import { reportErrorMessage } from './report-errors';

/**
 * "Exportar CSV" (REL-02.1): baixa a tabela de posts do período e dos filtros atuais. A rota exige o
 * token, então o arquivo vem pelo `fetch` (Blob) e não por um link direto.
 */
export function ExportCsvButton({
  locationId,
  filters,
}: {
  locationId: string;
  filters: MetricsExportFilters;
}) {
  const exportCsv = useMutation({
    mutationFn: () => metricsApi.exportCsv(locationId, filters),
    onError: (error) => toast.error(reportErrorMessage(error)),
  });
  return (
    <Button
      variant="outline"
      disabled={!locationId || exportCsv.isPending}
      onClick={() => exportCsv.mutate()}
    >
      {exportCsv.isPending ? <Loader aria-hidden className="animate-spin" /> : <Download aria-hidden />}
      Exportar CSV
    </Button>
  );
}
