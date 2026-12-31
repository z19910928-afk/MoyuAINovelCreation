(function (root) {
  'use strict';

  const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  const entityList = value => Array.isArray(value) && value.every(item => object(item) && typeof item.id === 'string');

  // Live drafts contain JSON data. Compare strings directly so the editor does
  // not serialize two complete manuscripts on each keypress.
  function sameDraft(left, right) {
    if (left === right) return true;
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
    if (Array.isArray(left)) {
      return Array.isArray(right) && left.length === right.length &&
        left.every((entry, index) => sameDraft(entry, right[index]));
    }
    if (Array.isArray(right)) return false;
    for (const key of Object.keys(left)) {
      if (!sameDraft(left[key], right[key])) return false;
    }
    for (const key of Object.keys(right)) {
      if (right[key] !== undefined && !Object.hasOwn(left, key)) return false;
    }
    return true;
  }

  // Keep the entire chapter directory. Omitting a row would mean deletion.
  // Only bodies identical to an acknowledged revision may be shared.
  function compactState(sent, base) {
    if (!base?.head_revision || !Number.isInteger(base.version) ||
        !sent?.project?.id || sent.project.id !== base.project?.id ||
        sent.branch_id !== base.branch_id || !Array.isArray(base.chapters) ||
        !Array.isArray(sent.chapters) ||
        sent.chapters.reduce((n, c) => n + (c.body?.length || 0), 0) < 100000) return sent;
    const previous = new Map(base.chapters.map(c => [c.id, c]));
    const shared = [];
    const chapters = sent.chapters.map(chapter => {
      const old = previous.get(chapter.id);
      if (!old?.revision_id || old.revision_id !== chapter.revision_id ||
          typeof old.body !== 'string' || old.body !== chapter.body) return chapter;
      const {body, ...metadata} = chapter;
      shared.push(chapter.id);
      return metadata;
    });
    return shared.length ? {...sent, chapters, shared_body_ids: shared} : sent;
  }

  // 同一书稿的设定、记忆和伏笔也能独立编辑。书库按入库顺序返回，按编号核对作者填写的字段。
  function matchesDraftReferences(sent, remote) {
    const declared = (item, saved, keys) => keys.every(key => !Object.hasOwn(item, key) || sameDraft(item[key], saved[key]));
    const scope = ['knowledge_scope', 'known_by', 'epistemic_mode', 'valid_start', 'valid_end'];
    const records = new Map(remote.records.map(item => [item.id, item]));
    if (records.size !== remote.records.length || records.size !== sent.records.length) return false;
    const cardFields = [...scope, 'private', 'available_from', 'branch_id'];
    for (const item of sent.records) {
      const saved = records.get(item.id);
      if (!saved || saved.type !== (item.type || '其他') || saved.name !== (item.name || '未命名') ||
          saved.description !== (item.description || '') || !declared(item, saved, cardFields) ||
          (!sameDraft(item.aliases || [], saved.aliases || []) &&
           !sameDraft(normalizeAliases(item.aliases), normalizeAliases(saved.aliases)))) return false;
    }

    // 存入正文可能令记忆失效或重定位，书库也会保留已拒绝的历史记录。
    const memories = new Map(remote.memory.map(item => [item.id, item]));
    if (memories.size !== remote.memory.length) return false;
    const memoryFields = [...scope, 'key', 'name', 'note', 'source'];
    for (const item of sent.memory) {
      const saved = memories.get(item.id);
      if (!saved || saved.type !== (item.type || '其他') || !declared(item, saved, memoryFields)) return false;
      memories.delete(item.id);
      const status = ['accepted', '已确认'].includes(item.status) ? '已确认' :
        ['rejected', '已拒绝'].includes(item.status) ? '已拒绝' :
        ['stale', 'superseded'].includes(item.status) ? item.status : 'candidate';
      if (saved.status !== status && !(saved.status === 'stale' && ['candidate', '已确认'].includes(status))) return false;
    }
    for (const item of memories.values()) if (!['已拒绝', 'stale', 'superseded'].includes(item.status)) return false;

    // 无编号的旧伏笔由书库补号。只比较所属阶段及文字，保留同文不同卡的数量。
    for (const stage of ['setup', 'develop', 'payoff']) {
      const saved = new Map(remote.plot[stage].map(item => [item.id, item.text]));
      if (saved.size !== remote.plot[stage].length) return false;
      const legacy = [];
      for (const row of sent.plot[stage]) {
        const text = receiptText(typeof row === 'string' ? row : row.text);
        if (!text) continue;
        if (typeof row === 'string') legacy.push(text);
        else if (saved.get(row.id) !== text || !saved.delete(row.id)) return false;
      }
      if (!sameDraft(legacy.sort(), [...saved.values()].sort())) return false;
    }
    return true;
  }

  // 与书库的 str.strip 对齐。它还去掉分隔符等空白，但不会去掉字节顺序标记。
  function receiptText(text) {
    const space = /[\p{White_Space}\u001c-\u001f]/u;
    let start = 0, end = text.length;
    while (start < end && space.test(text[start])) start++;
    while (end > start && space.test(text[end - 1])) end--;
    return text.slice(start, end);
  }

  // 别名在入库时去除空白并按大小写去重，保留首次出现的写法。
  function normalizeAliases(values) {
    if (values === undefined || values === null) return [];
    if (!Array.isArray(values) || values.length > 20) return null;
    const seen = new Set(), names = [];
    for (const raw of values) {
      if (typeof raw !== 'string' || raw.length > 200 || (raw.length > 100 && Array.from(raw).length > 100)) return null;
      const name = receiptText(raw);
      if (!name) continue;
      // 先转小写使 ẞ 与 ß 都能对应 SS，保留无点的 ı，不把它与 i 合并。
      const key = name.toLowerCase().replace(/[^ı]+/gu, part => part.toUpperCase());
      if (!seen.has(key)) names.push(name);
      seen.add(key);
    }
    return names;
  }

  function changedRange(before, after) {
    const a = Array.from(before);
    const b = Array.from(after);
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let suffix = 0;
    while (suffix < a.length - start && suffix < b.length - start &&
      a[a.length - suffix - 1] === b[b.length - suffix - 1]) suffix++;
    return {start, end: a.length - suffix, replacement: b.slice(start, b.length - suffix)};
  }

  function mergeText(base, local, remote) {
    if (equal(local, remote)) return {value: local};
    if (equal(local, base)) return {value: remote};
    if (equal(remote, base)) return {value: local};
    const left = changedRange(base, local);
    const right = changedRange(base, remote);
    // A shared start makes an insertion's placement against a deletion or replacement ambiguous.
    const sameStart = left.start === right.start;
    if (sameStart || !(left.end <= right.start || right.end <= left.start)) return {conflict: true};
    let chars = Array.from(base);
    for (const change of [left, right].sort((a, b) => b.start - a.start)) {
      chars = chars.slice(0, change.start).concat(change.replacement, chars.slice(change.end));
    }
    return {value: chars.join('')};
  }

  // 先保留一方的章序，另一方独有的新增/恢复章节跟在原来的前一章后面。
  function includeMissingChapters(primary, secondary) {
    const known = new Set(primary), after = new Map();
    let anchor = null;
    for (const id of secondary) {
      if (known.has(id)) { anchor = id; continue; }
      if (!after.has(anchor)) after.set(anchor, []);
      after.get(anchor).push(id);
    }
    return [...(after.get(null) || []), ...primary.flatMap(id => [id, ...(after.get(id) || [])])];
  }

  function merge(base, local, remote, choices = {}, sentFields) {
    // 回执中断，书库可能接收过中间稿。只核对等待期间再改过的栏。
    const verify = new Map();
    if (sentFields?.size) {
      const mine = new Map(local.chapters.map(c => [c.id, c]));
      for (const [id, sent] of sentFields) {
        const changed = new Set();
        for (const [name, value] of sent) {
          if (mine.get(id)?.[name] !== value) changed.add(name);
        }
        if (changed.size) verify.set(id, changed);
      }
    }
    const conflicts = [];
    // The returned draft already contains every non-conflicting remote edit.
    // Keep that version as the new baseline, except at unresolved paths.
    // Merging from the old base again would append accepted text twice.
    let conflictBase;
    function retainConflict(path, before) {
      if (!path.length) { conflictBase = copy(before); return; }
      if (conflictBase === undefined) conflictBase = copy(remote);
      let parent = conflictBase;
      for (const part of path.slice(0, -1)) {
        parent = Array.isArray(parent) ? parent.find(row => row.id === part) : parent[part];
      }
      const key = path.at(-1);
      if (Array.isArray(parent)) {
        const index = parent.findIndex(row => row.id === key);
        if (before === undefined) {
          if (index >= 0) parent.splice(index, 1);
        } else if (index < 0) parent.push(copy(before));
        else parent[index] = copy(before);
      } else if (before === undefined) delete parent[key];
      else parent[key] = copy(before);
    }
    function conflict(path, before, ours, theirs) {
      retainConflict(path, before);
      conflicts.push({path: path.join('/'), base: copy(before), local: copy(ours), remote: copy(theirs)});
      return copy(ours);
    }
    // 编辑器只把既有审稿标为过期，书库则在正文或章节计划改动后清空整份审稿。
    // 只合并同一份报告的失效标记，保留不同的审稿、作者备注和正文各自的冲突。
    function sameInvalidation(previous, edited, reset) {
      return object(previous) && edited.review_status === 'stale' && edited.review?.status === 'stale' &&
        reset.review_status === 'unreviewed' && reset.reviewed_at == null && !reset.review_valid &&
        object(reset.review) && !Object.keys(reset.review).length &&
        sameDraft(edited.review, {...previous, status: 'stale'});
    }
    function visit(before, ours, theirs, path) {
      const key = path.join('/');
      if (Object.prototype.hasOwnProperty.call(choices, key)) return copy(choices[key]);
      if (path.length === 1 && ['version', 'head_revision', 'project_id', 'branch_id'].includes(path[0])) return copy(theirs);
      if (equal(ours, theirs)) return copy(ours);
      // 即使整章回到原值，也要走到具体栏目，避免在父层提前取了远端内容。
      const check = verify.size && (!path.length || (path[0] === 'chapters' &&
        (path.length === 1 || (verify.has(path[1]) && (path.length === 2 || verify.get(path[1]).has(path[2]))))));
      if (!check && equal(ours, before)) return copy(theirs);
      if (equal(theirs, before)) return copy(ours);
      if (check && (path.length === 3 || (path.length === 2 && (!ours || !theirs)))) {
        return conflict(path, before, ours, theirs);
      }
      // 归档后的记忆回执会把旧审稿重置为“未审稿”，此时用户续写会标为“已过期”。
      // 两者均已撤销通过状态，合并为书库认可的未审稿。正文和真实的审稿分歧仍按原规则核对。
      if (path.length === 3 && path[0] === 'chapters' && path[2] === 'review_status' &&
        ((ours === 'stale' && theirs === 'unreviewed') || (ours === 'unreviewed' && theirs === 'stale'))) {
        return 'unreviewed';
      }
      if (path.at(-1) === 'updated') {
        const left = typeof ours === 'number' ? ours : Date.parse(ours);
        const right = typeof theirs === 'number' ? theirs : Date.parse(theirs);
        if (Number.isFinite(left) && Number.isFinite(right)) return Math.max(left, right);
        return copy(theirs);
      }
      if (typeof before === 'string' && typeof ours === 'string' && typeof theirs === 'string' &&
        ['body', 'summary', 'description', 'recap', 'scene_plan', 'next_brief'].includes(path.at(-1))) {
        const result = mergeText(before, ours, theirs);
        if (!result.conflict) {
          // 首尾各改一处，合起来可能超过书库及本机恢复上限。保留两稿供作者核对。
          const chapterLimit = path.length === 3 && path[0] === 'chapters' ?
            ({chapter_goal: 5000, scene_plan: 20000, pov: 500, foreshadowing_op: 10000,
              hook: 5000, recap: 20000, next_brief: 20000})[path[2]] : 0;
          const limit = path.length === 2 && path[0] === 'project' && path[1] === 'summary' ? 50000 :
            path.length === 3 && path[0] === 'records' && path[2] === 'description' ? 20000 : chapterLimit || 0;
          if (limit && result.value.length > limit && Array.from(result.value).length > limit) {
            return conflict(path, before, ours, theirs);
          }
          return result.value;
        }
      }
      if (object(before) && object(ours) && object(theirs)) {
        const value = {};
        for (const field of new Set([...Object.keys(before), ...Object.keys(ours), ...Object.keys(theirs)])) {
          if (field === 'review' && path.length === 2 && path[0] === 'chapters' &&
              (sameInvalidation(before.review, ours, theirs) || sameInvalidation(before.review, theirs, ours))) {
            value.review = {};
            continue;
          }
          const result = visit(before[field], ours[field], theirs[field], [...path, field]);
          if (result !== undefined) value[field] = result;
        }
        // 书库按秒记时，浏览器可能保留毫秒。重连读回已保存的同稿时，不应只为时间差再保存一次。
        if (path.length === 2 && path[0] === 'chapters' && value.updated !== theirs.updated &&
            Object.hasOwn(theirs, 'updated') && sameDraft({...value, updated: theirs.updated}, theirs)) {
          value.updated = theirs.updated;
        }
        return value;
      }
      if (entityList(before) && entityList(ours) && entityList(theirs)) {
        const bm = new Map(before.map(item => [item.id, item]));
        const lm = new Map(ours.map(item => [item.id, item]));
        const rm = new Map(theirs.map(item => [item.id, item]));
        let ids = [...theirs.map(item => item.id), ...ours.filter(item => !rm.has(item.id)).map(item => item.id)];
        if (path.length === 1 && path[0] === 'chapters') {
          // 仅比较三份目录共有的章号，免得把新增、移除和改正文误判成两边都调序。
          const shared = id => bm.has(id) && lm.has(id) && rm.has(id);
          const baseline = [...bm.keys()].filter(shared);
          const left = [...lm.keys()].filter(shared), right = [...rm.keys()].filter(shared);
          const moved = !equal(left, baseline);
          const localIds = includeMissingChapters([...lm.keys()], rm.keys());
          const remoteIds = includeMissingChapters([...rm.keys()], lm.keys());
          const orderPath = 'chapters/@order';
          ids = moved ? localIds : remoteIds;
          if (moved && !equal(right, baseline) && !equal(left, right)) {
            if (Array.isArray(choices[orderPath])) {
              ids = includeMissingChapters(choices[orderPath], ids);
            } else {
              conflicts.push({path: orderPath, kind: 'chapter-order', base: baseline, local: localIds, remote: remoteIds});
              // 重新打开时仍要用原章序判断冲突，已合并的正文则继续以书库内容为基准。
              if (conflictBase === undefined) conflictBase = copy(remote);
              const rows = new Map(conflictBase.chapters.map(row => [row.id, row]));
              const original = [...bm.keys()].filter(id => rows.has(id));
              conflictBase.chapters = includeMissingChapters(original, rows.keys()).map(id => rows.get(id));
            }
          }
        }
        return ids.map(id => visit(bm.get(id), lm.get(id), rm.get(id), [...path, id])).filter(item => item !== undefined);
      }
      return conflict(path, before, ours, theirs);
    }
    const value = visit(base, local, remote, []);
    return conflicts.length ? {value, conflicts, conflictBase} : {value, conflicts};
  }

  function codepointOffset(text, utf16Offset) {
    return Array.from(String(text).slice(0, utf16Offset)).length;
  }

  function utf16Offset(text, codepoint) {
    return Array.from(String(text)).slice(0, codepoint).join('').length;
  }

  // A textarea collapses each CRLF into one newline. Stored quotations use
  // the original text (in code points), selections use DOM UTF-16 offsets.
  function editorText(text) {
    return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
  }

  function editorOffset(text, point) {
    return editorText(Array.from(text).slice(0, point).join('')).length;
  }

  // Translate a DOM offset to a UTF-16 index in the original text.
  function sourceOffset(text, offset) {
    if (!text.includes('\r\n')) return offset;
    let raw = 0;
    for (let i = 0; i < offset && raw < text.length; i++) {
      raw += text[raw] === '\r' && text[raw + 1] === '\n' ? 2 : 1;
    }
    return raw;
  }

  const api = {copy, equal, sameDraft, normalizeAliases, matchesDraftReferences, compactState, merge, mergeText, changedRange, codepointOffset, utf16Offset, editorText, editorOffset, sourceOffset};
  root.MoyuSync = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
