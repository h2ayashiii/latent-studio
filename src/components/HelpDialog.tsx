import { IconButton } from "./Controls";

interface Props {
  onClose: () => void;
}

const SECTIONS: { title: string; rows: [string, string][] }[] = [
  {
    title: "Prompt",
    rows: [
      ["<lora:name:0.8>", "Applies a LoRA (model and CLIP strength). <lora:name:0.8:0.5> sets them apart"],
      ["embedding:name", "Uses a textual inversion embedding"],
      ["(word:1.2)", "Weights words (ComfyUI's syntax)"],
      ["__name__", "Wildcard: a random line of wildcards/name.txt, chosen from the seed"],
      ["{a|b|c}", "Picks one of the choices, chosen from the seed"],
      ["# or //", "A line starting with these is a comment"],
      ["Styles", "Saved text added to the prompt; {prompt} in a style marks where the prompt goes"],
    ],
  },
  {
    title: "Keys",
    rows: [
      ["Ctrl+Enter", "Generate; while generating, stop"],
      ["Enter / Tab", "Insert the suggestion while typing <lora: or embedding:"],
      ["Ctrl / Shift + click", "Select several images (Images view); Delete removes them"],
    ],
  },
  {
    title: "Files",
    rows: [
      ["Images", "Saved in the output folder by date, with the parameters in the PNG"],
      ["Models", "Read from the models folder chosen in the backend settings; the app does not download models"],
    ],
  },
];

export function HelpDialog({ onClose }: Props) {
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog help-dialog" role="dialog" aria-label="Help">
        <div className="dialog-header">
          <span>Help</span>
          <IconButton icon="close" title="Close" onClick={onClose} />
        </div>
        {SECTIONS.map((section) => (
          <div key={section.title} className="help-section">
            <div className="dialog-label">{section.title}</div>
            <table className="help-table">
              <tbody>
                {section.rows.map(([key, text]) => (
                  <tr key={key}>
                    <td>
                      <code>{key}</code>
                    </td>
                    <td>{text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </div>
  );
}
