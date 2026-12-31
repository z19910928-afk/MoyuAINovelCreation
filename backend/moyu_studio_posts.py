"""创作台写入入口。固定路径优先，带编号的路径保持原有匹配顺序。"""
from __future__ import annotations

from collections.abc import Callable

from . import moyu_post_conception as conception
from . import moyu_post_editorial as editorial
from . import moyu_post_memory as memory
from . import moyu_post_partner as partner
from . import moyu_post_workspace as workspace
from . import moyu_studio_ext as studio

Action = Callable[[studio.StudioPostRequest], None]

EXACT: dict[str, Action] = {
    "/api/studio/partner/prefs": partner.partner_prefs,
    "/api/studio/partner/context-preview": partner.partner_context_preview,
    "/api/studio/partner/finalize": partner.partner_finalize,
    "/api/studio/partner/proposals/batch-apply": partner.partner_proposals_batch_apply,
    "/api/studio/partner/chapters/apply-patches": partner.partner_chapters_apply_patches,
    "/api/studio/outline/volume-guide": partner.outline_volume_guide,
    "/api/studio/outline/volume-guide/generate": partner.outline_volume_guide_generate,
    "/api/studio/outline/stages/save": partner.outline_stages_save,
    "/api/studio/outline/stages/delete": partner.outline_stages_delete,
    "/api/studio/outline/stages/generate": partner.outline_stages_generate,
    "/api/studio/outline/stage/audit": partner.outline_stage_audit,
    "/api/studio/outline/chapter-ext": partner.outline_chapter_ext,
    "/api/studio/outline/wizard-import": partner.outline_wizard_import,
    "/api/studio/outline/chapter-plan/materialize": partner.outline_chapter_plan_materialize,
    "/api/studio/wiki/note": memory.wiki_note,
    "/api/studio/wiki/export-obsidian": memory.wiki_export_obsidian,
    "/api/studio/wiki/export-vault": memory.wiki_export_obsidian,
    "/api/studio/wiki/relation": memory.wiki_relation,
    "/api/studio/voice-profile/scan": memory.voice_profile_scan,
    "/api/studio/voice-profile": memory.voice_profile,
    "/api/studio/chapter-auto-digest": memory.chapter_auto_digest,
    "/api/studio/batch-extract-cards": memory.batch_extract_cards,
    "/api/studio/world-ledger/commit": memory.world_ledger_commit,
    "/api/studio/maintenance/compact-chunks": workspace.maintenance_compact_chunks,
    "/api/studio/model-capabilities/sync": workspace.model_capabilities_sync,
    "/api/studio/model-connections/sync-to-project": workspace.model_connections_sync_to_project,
    "/api/studio/ai-trace/clear": workspace.ai_trace_clear,
    "/api/studio/conception/save-prompt": conception.conception_save_prompt,
    "/api/studio/conception/directions": conception.conception_directions,
    "/api/studio/conception/refresh-trends": conception.conception_refresh_trends,
    "/api/studio/conception/bible": conception.conception_bible,
    "/api/studio/conception/foundation": conception.conception_foundation,
    "/api/studio/conception/outline": conception.conception_outline,
    "/api/studio/conception/chapters": conception.conception_chapters,
    "/api/studio/conception/refine-field": conception.conception_refine_field,
    "/api/studio/prompt-workshop/apply-suite": workspace.prompt_workshop_apply_suite,
    "/api/studio/prompt-workshop/restore-all": workspace.prompt_workshop_restore_all,
    "/api/studio/prompt-workshop/import": workspace.prompt_workshop_import,
    "/api/studio/chapters/reorder": workspace.chapters_reorder,
    "/api/studio/chapters/assign-volume": workspace.chapters_assign_volume,
    "/api/studio/export/docx": workspace.export_docx,
    "/api/studio/export/txt-zip": workspace.export_docx,
    "/api/studio/replace-across-book": workspace.replace_across_book,
    "/api/studio/role-routing": editorial.role_routing,
    "/api/studio/editorial-audit": editorial.editorial_audit,
    "/api/studio/editorial-rewrite": editorial.editorial_rewrite,
}

WITH_ID: tuple[tuple[str, str, Action], ...] = (
    ("/api/studio/partner/proposals/", "/apply", partner.partner_proposals_apply),
    ("/api/studio/partner/proposals/", "/rollback", partner.partner_proposals_rollback),
    ("/api/studio/partner/proposals/", "/dismiss", partner.partner_proposals_dismiss),
    ("/api/studio/partner/tx/", "/rollback", partner.partner_tx_rollback),
    ("/api/studio/partner/sessions/", "/rename", partner.partner_sessions_rename),
    ("/api/studio/projects/", "/profile", workspace.projects_profile),
)


def resolve(path: str) -> Action | None:
    action = EXACT.get(path)
    if action is not None:
        return action
    for prefix, suffix, action in WITH_ID:
        if path.startswith(prefix) and path.endswith(suffix):
            return action
    return None
