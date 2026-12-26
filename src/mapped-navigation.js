function isDirectChild(parent, path) {
  const prefix = `${parent.replace(/[\\/]+$/, '').replaceAll('/', '\\').toLowerCase()}\\`;
  if (typeof path !== 'string' || !path.replaceAll('/', '\\').toLowerCase().startsWith(prefix)) return false;
  const name = path.slice(prefix.length);
  return !!name && !/[\\/:\x00]/.test(name) && !/^\.{1,2} *$/.test(name);
}

export function mappedTrail({ folder, folderTrail }) {
  if (Array.isArray(folderTrail) && folderTrail[0] === folder
    && folderTrail.every((path, i) => !i || isDirectChild(folderTrail[i - 1], path))) return folderTrail;
  return [folder];
}

export function followMappedFolder(panel, path) {
  const trail = mappedTrail(panel);
  const index = trail.indexOf(path);
  if (path === trail.at(-1) || (index < 0 && !isDirectChild(trail.at(-1), path))) return panel;
  return { ...panel, folderTrail: index === 0 ? undefined : index > 0 ? trail.slice(0, index + 1) : [...trail, path] };
}
