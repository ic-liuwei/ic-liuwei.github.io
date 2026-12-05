'use strict';

// Files the published branch needs but Hexo does not generate.
//
// - .nojekyll: GitHub Pages must serve the generated files verbatim instead of
//   running them through Jekyll.
// - .github/workflows/pages.yml: hexo deploy replaces the whole published
//   branch, so the workflow that deploys Pages has to ship with every build.
const fs = require('fs');
const path = require('path');

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dest);
    else fs.copyFileSync(src, dest);
  }
}

hexo.extend.filter.register('after_generate', function () {
  fs.mkdirSync(hexo.public_dir, { recursive: true });
  const nojekyll = path.join(hexo.public_dir, '.nojekyll');
  if (!fs.existsSync(nojekyll)) fs.writeFileSync(nojekyll, '');

  const workflows = path.join(hexo.base_dir, '.github');
  if (fs.existsSync(workflows)) {
    copyDir(workflows, path.join(hexo.public_dir, '.github'));
  }
});
