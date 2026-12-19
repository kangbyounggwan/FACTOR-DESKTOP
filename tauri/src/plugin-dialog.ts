export type PluginPrompt = {
  step: string;
  title: string;
  description: string;
  tone: "error" | "success" | "busy" | "question" | "danger" | "info";
  service?: string;
  primary?: string;
  secondary?: string;
  locked?: boolean;
  primaryDisabled?: boolean;
  wide?: boolean;
};
