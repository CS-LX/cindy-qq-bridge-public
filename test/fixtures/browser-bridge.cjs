const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');

function startBrowserBridge(globals) {
  const context = vm.createContext({
    AbortController,
    ...globals,
    document: {
      createElement: () => ({}),
      head: {
        appendChild(script) {
          const filename = path.join(root, script.src);
          vm.runInContext(fs.readFileSync(filename, 'utf8'), context, {filename});
          script.onload();
        }
      }
    }
  });
  const filename = path.join(root, 'main.js');
  vm.runInContext(fs.readFileSync(filename, 'utf8'), context, {filename});
  return context;
}

module.exports = {startBrowserBridge};
