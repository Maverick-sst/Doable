import { AppShell } from "@/components/app-shell";
import { GitHubSettings } from "@/components/settings/github";
import { PluginSettings } from "@/components/settings/plugins";
import { SkillSettings } from "@/components/settings/skills";
import { SystemSettings } from "@/components/settings/system";

export default function SettingsPage() {
  return (
    <AppShell padded>
      <div className="mx-auto max-w-[860px]">
        <h1 className="text-[26px] font-semibold tracking-[-0.035em] text-ink">Settings</h1>
        <PluginSettings />
        <SkillSettings />
        <GitHubSettings />
        <SystemSettings />
      </div>
    </AppShell>
  );
}
