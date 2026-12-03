import { MODULES, type ModuleKey } from '../config/modules';
import { AppShell } from '../components/shell/AppShell';
import { PageHeader } from '../components/shell/PageHeader';
import { Card } from '../components/primitives/Card';
import { EmptyState } from '../components/feedback/EmptyState';
import { Button } from '../components/primitives/Button';

export function ModulePlaceholderPage({
  module,
  title,
  breadcrumb,
}: {
  module: ModuleKey;
  title?: string;
  breadcrumb?: string;
}) {
  const mod = MODULES[module];
  return (
    <AppShell activeModule={module}>
      <PageHeader
        module={module}
        breadcrumbs={[{ label: mod.group }, { label: breadcrumb ?? mod.name }]}
        title={title ?? mod.name}
      />
      <Card>
        <EmptyState
          module={module}
          message={`${title ?? mod.name} page is scheduled in Step 4 of the implementation plan.`}
          action={
            <Button variant="primary" to="/dev/components">
              View shared components
            </Button>
          }
        />
      </Card>
    </AppShell>
  );
}
