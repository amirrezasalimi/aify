import "../sidepanel/style.css";
import "@mantine/core/styles.layer.css";
import { createRoot } from "react-dom/client";
import { Title, Text } from "@mantine/core";
import { AifyThemeProvider } from "@/components/aify-theme-provider";
import { SnapshotLibrary } from "@/components/snapshot-library";

createRoot(document.getElementById("root")!).render(<AifyThemeProvider>
  <main className="min-h-dvh min-w-0 space-y-4 bg-aify-surface p-4 sm:p-6">
    <header className="mx-auto max-w-6xl">
      <Title order={1} size="h2">Aify Snapshots</Title>
      <Text size="sm" c="dimmed">Browse saved areas, copy their contents, and preview their links.</Text>
    </header>
    <SnapshotLibrary fullPage />
  </main>
</AifyThemeProvider>);
