"""Source-cleaning public API, with native services loaded only when requested.

The deterministic subpackage is a standalone standard-library text core. Importing
it must not initialize the agent, database, PDF stack, or model providers.
Existing public imports retain their names and resolve to their original objects.
"""

from importlib import import_module
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .agent import (
        SourceCleaningAgentConfig,
        SourceCleaningAgentResult,
        run_source_cleaning_agent,
    )
    from .indexer import (
        build_cleaned_epub_source_document,
        build_source_document,
        propose_embedded_chapter_operations,
    )
    from .models import (
        CleaningResult,
        PhaseResult,
        PipelineResult,
        SearchHit,
        SourceBlock,
        SourceDocument,
    )
    from .operations import apply_cleaning_operations, write_cleaning_artifacts
    from .pdf_adapter import PDFIngestionConfig, propose_deterministic_operations
    from .pipeline import (
        DEFAULT_PHASE_MAX_ITERATIONS,
        MAX_PHASE_MAX_ITERATIONS,
        MIN_PHASE_MAX_ITERATIONS,
        PHASE_DESCRIPTIONS,
        PHASE_HELP_TEXT,
        PHASE_ORDER,
        SourceCleaningPipelineConfig,
        resolve_phase_max_iterations,
        run_cleaning_pipeline,
    )
    from .tools import SourceCleaningTools
    from .validators import SourceCleaningValidationReport, validate_cleaning_result

_EXPORTS = {
    "SourceCleaningAgentConfig": "agent",
    "SourceCleaningAgentResult": "agent",
    "run_source_cleaning_agent": "agent",
    "build_cleaned_epub_source_document": "indexer",
    "build_source_document": "indexer",
    "propose_embedded_chapter_operations": "indexer",
    "CleaningResult": "models",
    "PhaseResult": "models",
    "PipelineResult": "models",
    "SearchHit": "models",
    "SourceBlock": "models",
    "SourceDocument": "models",
    "apply_cleaning_operations": "operations",
    "write_cleaning_artifacts": "operations",
    "PDFIngestionConfig": "pdf_adapter",
    "propose_deterministic_operations": "pdf_adapter",
    "DEFAULT_PHASE_MAX_ITERATIONS": "pipeline",
    "MAX_PHASE_MAX_ITERATIONS": "pipeline",
    "MIN_PHASE_MAX_ITERATIONS": "pipeline",
    "PHASE_DESCRIPTIONS": "pipeline",
    "PHASE_HELP_TEXT": "pipeline",
    "PHASE_ORDER": "pipeline",
    "SourceCleaningPipelineConfig": "pipeline",
    "resolve_phase_max_iterations": "pipeline",
    "run_cleaning_pipeline": "pipeline",
    "SourceCleaningTools": "tools",
    "SourceCleaningValidationReport": "validators",
    "validate_cleaning_result": "validators",
}

__all__ = [
    "DEFAULT_PHASE_MAX_ITERATIONS",
    "MAX_PHASE_MAX_ITERATIONS",
    "MIN_PHASE_MAX_ITERATIONS",
    "PHASE_DESCRIPTIONS",
    "PHASE_HELP_TEXT",
    "PHASE_ORDER",
    "CleaningResult",
    "PDFIngestionConfig",
    "PhaseResult",
    "PipelineResult",
    "SearchHit",
    "SourceBlock",
    "SourceCleaningAgentConfig",
    "SourceCleaningAgentResult",
    "SourceCleaningPipelineConfig",
    "SourceCleaningTools",
    "SourceCleaningValidationReport",
    "SourceDocument",
    "apply_cleaning_operations",
    "build_cleaned_epub_source_document",
    "build_source_document",
    "propose_deterministic_operations",
    "propose_embedded_chapter_operations",
    "resolve_phase_max_iterations",
    "run_cleaning_pipeline",
    "run_source_cleaning_agent",
    "validate_cleaning_result",
    "write_cleaning_artifacts",
]


def __getattr__(name: str):
    module_name = _EXPORTS.get(name)
    if module_name is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    value = getattr(import_module(f".{module_name}", __name__), name)
    globals()[name] = value
    return value


def __dir__():
    return sorted(set(globals()) | set(__all__))
