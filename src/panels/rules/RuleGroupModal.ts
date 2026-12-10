import { Modal, Setting, type App } from 'obsidian';
import type { RuleFolder } from '../../rules/ruleFile';
import { labelWithElement } from '../../ui/guardedDomWrites';

export class RuleGroupModal extends Modal {
  constructor(
    app: App,
    private readonly group: RuleFolder,
    private readonly existing: boolean,
    private readonly commit: (group: RuleFolder) => Promise<void>,
  ) {
    super(app);
  }
  override onOpen(): void {
    this.setTitle(this.existing ? 'Edit group' : 'New group');
    let name = this.group.name,
      description = this.group.description ?? '';
    const groupName = new Setting(this.contentEl).setName('Group name');
    groupName.addText((input) => {
      labelWithElement(input.inputEl, groupName.nameEl);
      input.setValue(name).onChange((v) => {
        name = v;
      });
    });
    const groupDescription = new Setting(this.contentEl).setName('Group description');
    groupDescription.addTextArea((input) => {
      labelWithElement(input.inputEl, groupDescription.nameEl);
      input.setValue(description).onChange((v) => {
        description = v;
      });
    });
    const error = this.contentEl.createDiv({ attr: { role: 'alert' } });
    const label = this.existing ? 'Update group' : 'Create group';
    new Setting(this.contentEl).addButton((button) => {
      button
        .setButtonText(label)
        .setCta()
        .onClick(async () => {
          button.setDisabled(true);
          try {
            await this.commit({ ...this.group, name, description });
            this.close();
          } catch (cause) {
            error.setText(cause instanceof Error ? cause.message : 'Could not save group.');
            button.setDisabled(false);
          }
        });
    });
  }
  override onClose(): void {
    this.contentEl.empty();
  }
}
