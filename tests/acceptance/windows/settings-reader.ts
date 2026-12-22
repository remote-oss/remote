/**
 * @fileoverview The page script the settings reader stands in the Settings editor's renderer with, reading an enum
 * setting's dropdown. The editor keys the setting on the row's contents element, not on the row, and draws a native
 * select's dropdown no DOM at all, so the script names both on its way.
 */

/** The page script that reads the options of the enum setting `settingId`'s dropdown in the Settings editor: it finds the row the setting keys — on the row or on the row's contents element — and reads the options the row's control stands on, or leaves the rows it saw for the caller to name. */
export function enumOptionsPageOf(settingId: string): string {
  return `(async () => {
    const items = [...document.querySelectorAll('.settings-editor .setting-item')];
    // The editor keys the setting on the row, or on the row's contents element, across its generations.
    const holdsKey = each =>
      each.getAttribute('data-key') === ${JSON.stringify(settingId)} ||
      [...each.querySelectorAll('[data-key]')].some(
        child => child.getAttribute('data-key') === ${JSON.stringify(settingId)},
      );
    const row = items.find(holdsKey);
    const readoutOf = each => ({
      class: each.className,
      key: each.getAttribute('data-key') ?? '',
      keyed: [...each.querySelectorAll('[data-key]')].map(child => child.getAttribute('data-key')),
      title: (each.querySelector('.setting-item-title')?.textContent ?? '').trim(),
      hasSelect: each.querySelector('.setting-item-control select') !== null,
    });
    if (row === undefined) {
      return {options: null, readout: JSON.stringify(items.map(readoutOf)), control: ''};
    }
    const control = (row.querySelector('.setting-item-control')?.innerHTML ?? '').slice(0, 600);
    const select = row.querySelector('.setting-item-control select');
    if (select === null) {
      return {options: null, readout: JSON.stringify([readoutOf(row)]), control};
    }
    const tick = () => new Promise(resolve => setTimeout(resolve, 50));
    const until = async (ask, failure) => {
      for (let count = 0; count < 100; count += 1) {
        if (ask()) {
          return;
        }
        await tick();
      }
      throw new Error(failure());
    };
    const key = name => new KeyboardEvent('keydown', {
      key: name,
      code: name,
      keyCode: name === 'ArrowDown' ? 40 : 27,
      which: name === 'ArrowDown' ? 40 : 27,
      bubbles: true,
      cancelable: true,
    });
    const paneText = () => (
      document.querySelector('.monaco-select-box-dropdown-container .select-box-details-pane')?.textContent ?? ''
    ).trim();
    const opened = () => document.querySelector('.monaco-select-box-dropdown-container .select-box-dropdown-list-container');
    select.click();
    let list = null;
    for (let count = 0; count < 40 && list === null; count += 1) {
      await tick();
      list = opened();
    }
    if (list === null) {
      // A native select: the editor draws its dropdown no DOM, so the options stand in the select itself.
      select.blur();
      const options = [...select.options].map(option => ({
        label: (option.textContent ?? '').trim(),
        description: (option.getAttribute('aria-description') ?? '').trim(),
      }));
      return {options, readout: '', control: ''};
    }
    const options = [];
    let previous = '';
    const total = select.options.length;
    for (let count = 0; count < total; count += 1) {
      if (count > 0) {
        list.dispatchEvent(key('ArrowDown'));
      }
      await until(
        () => paneText() !== previous,
        () => 'the details pane to show the description of ' + JSON.stringify(select.options[select.selectedIndex].text),
      );
      const description = paneText();
      options.push({label: select.options[select.selectedIndex].text, description});
      previous = description;
    }
    list.dispatchEvent(key('Escape'));
    await until(
      () => select.getAttribute('aria-expanded') === 'false',
      () => 'the dropdown to close on Escape',
    );
    return {options, readout: '', control: ''};
  })()`;
}
