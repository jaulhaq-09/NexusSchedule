"""Idempotent, data-preserving migration for workspace and department scoping.

This project does not use Alembic yet. The migration deliberately backfills old
single-workspace records into workspace 9 and leaves existing timetable JSON
untouched. It is safe to run on every API startup.
"""

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError


_WORKSPACE_TABLES = (
    "users",
    "departments",
    "faculty",
    "subjects",
    "rooms",
    "labs",
    "sections",
    "saved_timetables",
    "saved_faculty_tt",
    "faculty_availability",
    "teaching_assignments",
    "additional_classes",
    "audit_logs",
)


def _is_privilege_error(exc: Exception) -> bool:
    orig = getattr(exc, "orig", exc)
    if getattr(orig, "pgcode", None) == "42501":
        return True
    msg = str(exc).lower()
    return (
        "must be owner of table" in msg
        or "must be owner of index" in msg
        or "permission denied" in msg
    )


def _ownership_fix_hint(current_user: str) -> str:
    return (
        f"Run the following once as PostgreSQL superuser (e.g. 'postgres') on your database:\n"
        f"  DO $$ DECLARE r record; BEGIN\n"
        f"    FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP\n"
        f"      EXECUTE format('ALTER TABLE public.%I OWNER TO {current_user}', r.tablename);\n"
        f"    END LOOP;\n"
        f"  END $$;"
    )


def _has_column(conn, table: str, column: str) -> bool:
    return bool(conn.execute(text("""
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND table_name = :table_name
           AND column_name = :column_name
         LIMIT 1
    """), {"table_name": table, "column_name": column}).first())


def _has_constraint(conn, table: str, name: str) -> bool:
    return bool(conn.execute(text("""
        SELECT 1
          FROM pg_constraint
         WHERE conname = :name
           AND conrelid = to_regclass(:table_name)
         LIMIT 1
    """), {"name": name, "table_name": table}).first())


def _has_index(conn, index_name: str) -> bool:
    return bool(conn.execute(text("""
        SELECT 1
          FROM pg_indexes
         WHERE schemaname = current_schema()
           AND indexname = :index_name
         LIMIT 1
    """), {"index_name": index_name}).first())


def _add_column_if_missing(
    conn, table: str, column: str, definition: str, current_user: str
) -> None:
    if _has_column(conn, table, column):
        return
    try:
        conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {definition}"))
    except SQLAlchemyError as exc:
        if _is_privilege_error(exc):
            raise RuntimeError(
                f"Database migration needs to add missing column '{table}.{column}', "
                f"but PostgreSQL user '{current_user}' is not the owner of table '{table}'.\n"
                f"{_ownership_fix_hint(current_user)}"
            ) from exc
        raise


def _run_optional_ddl(
    conn, sql: str, description: str, warned: list[bool], current_user: str
) -> None:
    try:
        with conn.begin_nested():
            conn.execute(text(sql))
    except SQLAlchemyError as exc:
        if _is_privilege_error(exc):
            if not warned[0]:
                warned[0] = True
                print(
                    f"[MIGRATION WARNING] Skipped {description} because '{current_user}' lacks table ownership.\n"
                    f"{_ownership_fix_hint(current_user)}"
                )
            return
        raise


def _drop_index_if_exists(
    conn, index_name: str, warned: list[bool], current_user: str
) -> None:
    if not _has_index(conn, index_name):
        return
    _run_optional_ddl(
        conn, f"DROP INDEX IF EXISTS {index_name}", f"drop index {index_name}", warned, current_user
    )


def _drop_constraint_if_exists(
    conn, table: str, constraint_name: str, warned: list[bool], current_user: str
) -> None:
    if not _has_constraint(conn, table, constraint_name):
        return
    _run_optional_ddl(
        conn,
        f"ALTER TABLE {table} DROP CONSTRAINT IF EXISTS {constraint_name}",
        f"drop constraint {table}.{constraint_name}",
        warned,
        current_user,
    )


def _create_index_if_missing(
    conn, index_name: str, ddl: str, warned: list[bool], current_user: str
) -> None:
    if _has_index(conn, index_name):
        return
    _run_optional_ddl(conn, ddl, f"create index {index_name}", warned, current_user)


def run_scoping_migration(engine) -> None:
    warned = [False]
    with engine.begin() as conn:
        # Avoid concurrent app workers attempting the same DDL/backfill during
        # a rolling startup. The transaction releases this lock on completion.
        conn.execute(text("SELECT pg_advisory_xact_lock(741920, 1)"))
        current_user = conn.execute(text("SELECT current_user")).scalar() or "timetable_user"
        conn.execute(text("""
            INSERT INTO workspaces (id, name, description, is_active)
            VALUES (9, 'Default Institution', 'Migrated single-workspace installation', TRUE)
            ON CONFLICT (id) DO NOTHING
        """))

        for table in _WORKSPACE_TABLES:
            _add_column_if_missing(
                conn, table, "workspace_id", "INTEGER NOT NULL DEFAULT 9", current_user
            )

        # Bring legacy tables forward before either the backfill SQL or the
        # ORM starts selecting the expanded models. CREATE TABLE IF NOT EXISTS
        # cannot add fields to a table that already existed.
        for col, ddl in (
            ("name", "VARCHAR(200)"),
            ("code", "VARCHAR(50)"),
            ("short_name", "VARCHAR(100)"),
            ("hod_name", "VARCHAR(200)"),
            ("hod_email", "VARCHAR(200)"),
            ("is_active", "BOOLEAN DEFAULT TRUE"),
            ("created_at", "TIMESTAMPTZ DEFAULT now()"),
            ("updated_at", "TIMESTAMPTZ"),
        ):
            _add_column_if_missing(conn, "departments", col, ddl, current_user)
        conn.execute(text("""
            UPDATE departments
               SET name = COALESCE(NULLIF(btrim(name), ''), NULLIF(btrim(to_jsonb(departments)->>'department_name'), ''), 'Department ' || id::text),
                   code = COALESCE(NULLIF(btrim(code), ''), NULLIF(btrim(to_jsonb(departments)->>'department_code'), ''), 'DEPT-' || id::text),
                   is_active = COALESCE(is_active, TRUE)
             WHERE name IS NULL OR btrim(name) = ''
                OR code IS NULL OR btrim(code) = ''
                OR is_active IS NULL
        """))

        _COLUMN_MIGRATIONS = (
            ("subjects", "department_id", "INTEGER REFERENCES departments(id)"),
            ("subjects", "cluster", "INTEGER"),
            ("subjects", "semester", "INTEGER"),
            ("subjects", "course_category", "VARCHAR"),
            ("subjects", "is_core", "BOOLEAN DEFAULT FALSE"),
            ("subjects", "coordinator_faculty_id", "INTEGER REFERENCES faculty(id)"),
            ("subjects", "coordinator_assigned_at", "TIMESTAMPTZ"),
            ("subjects", "ai_suggestions_cache", "VARCHAR"),
            ("labs", "lab_code", "VARCHAR"),
            ("labs", "batch", "VARCHAR"),
            ("labs", "hours_per_week", "INTEGER DEFAULT 2"),
            ("labs", "room_id", "INTEGER REFERENCES rooms(id)"),
            ("labs", "paired_lab_name", "VARCHAR"),
            ("labs", "created_at", "TIMESTAMP DEFAULT now()"),
            ("labs", "updated_at", "TIMESTAMP DEFAULT now()"),
            ("labs", "department_id", "INTEGER REFERENCES departments(id)"),
            ("labs", "cluster", "INTEGER"),
            ("sections", "cluster", "INTEGER NOT NULL DEFAULT 1"),
            ("sections", "department_id", "INTEGER REFERENCES departments(id)"),
            ("saved_timetables", "department_id", "INTEGER REFERENCES departments(id)"),
            ("saved_timetables", "class_teacher", "VARCHAR"),
            ("saved_timetables", "subject_config", "TEXT"),
            ("saved_timetables", "lab_config", "TEXT"),
            ("saved_timetables", "pinned_slots", "TEXT"),
            ("saved_timetables", "created_at", "TIMESTAMPTZ DEFAULT now()"),
            ("saved_timetables", "academic_year", "VARCHAR(20)"),
            ("saved_timetables", "semester", "INTEGER"),
            ("saved_timetables", "cluster", "INTEGER"),
            ("saved_timetables", "is_archived", "BOOLEAN DEFAULT FALSE"),
            ("saved_timetables", "version", "INTEGER DEFAULT 1"),
            ("saved_timetables", "type", "VARCHAR DEFAULT 'section'"),
            ("saved_timetables", "faculty_name", "VARCHAR"),
            ("saved_faculty_tt", "department_id", "INTEGER REFERENCES departments(id)"),
            ("saved_faculty_tt", "cluster", "INTEGER"),
            ("saved_faculty_tt", "snapshot_type", "VARCHAR(20) NOT NULL DEFAULT 'regular'"),
            ("additional_classes", "department_id", "INTEGER REFERENCES departments(id)"),
            ("additional_classes", "academic_year", "VARCHAR(20)"),
            ("additional_classes", "cluster", "INTEGER"),
            ("additional_classes", "semester", "INTEGER"),
            ("rooms", "department_id", "INTEGER REFERENCES departments(id)"),
            ("rooms", "cluster", "INTEGER"),
            ("users", "department_id", "INTEGER REFERENCES departments(id)"),
            ("users", "cluster", "INTEGER"),
            ("users", "must_change_password", "BOOLEAN DEFAULT FALSE"),
            ("users", "token_version", "INTEGER NOT NULL DEFAULT 0"),
            ("users", "phone", "VARCHAR(20)"),
            ("users", "photo", "TEXT"),
            ("faculty", "department_id", "INTEGER REFERENCES departments(id)"),
            ("faculty", "cluster", "INTEGER"),
            ("faculty", "email", "VARCHAR"),
            ("faculty", "phone", "VARCHAR"),
            ("faculty", "labs", "VARCHAR"),
            ("audit_logs", "performed_by_user_id", "INTEGER"),
        )
        for table, col, ddl in _COLUMN_MIGRATIONS:
            _add_column_if_missing(conn, table, col, ddl, current_user)

        # Restore authoritative workspace ownership from department-linked
        # records. Legacy/null-owned rows remain in the default workspace.
        for table in ("users", "faculty", "subjects", "rooms", "labs", "sections"):
            conn.execute(text(f"""
                UPDATE {table} AS item
                   SET workspace_id = d.workspace_id
                  FROM departments AS d
                 WHERE item.department_id = d.id
            """))

        conn.execute(text("""
            UPDATE saved_timetables AS tt
               SET workspace_id = d.workspace_id,
                   department_id = COALESCE(tt.department_id, s.department_id),
                   cluster = COALESCE(tt.cluster, s.cluster)
              FROM sections AS s
              JOIN departments AS d ON d.id = s.department_id
             WHERE tt.section_id = s.id
        """))
        conn.execute(text("""
            UPDATE saved_timetables AS tt
               SET workspace_id = d.workspace_id
              FROM departments AS d
             WHERE tt.department_id = d.id
        """))
        conn.execute(text("""
            UPDATE saved_faculty_tt AS tt
               SET workspace_id = f.workspace_id,
                   department_id = f.department_id,
                   cluster = f.cluster
              FROM faculty AS f
             WHERE tt.faculty_id = f.id
        """))
        conn.execute(text("""
            UPDATE faculty_availability AS a
               SET workspace_id = f.workspace_id
              FROM faculty AS f
             WHERE a.faculty_id = f.id
        """))
        conn.execute(text("""
            UPDATE teaching_assignments AS a
               SET workspace_id = s.workspace_id
              FROM sections AS s
             WHERE a.section_id = s.id
        """))
        conn.execute(text("""
            WITH owners AS (
                SELECT a.id,
                       a.workspace_id AS existing_workspace_id,
                       MIN(s.workspace_id) AS workspace_id,
                       COUNT(DISTINCT s.workspace_id) AS workspace_count,
                       CASE WHEN COUNT(DISTINCT s.workspace_id) = 1 AND COUNT(DISTINCT s.department_id) = 1
                            THEN MIN(s.department_id) ELSE NULL END AS department_id,
                       CASE WHEN COUNT(DISTINCT s.workspace_id) = 1 AND COUNT(DISTINCT s.cluster) = 1
                            THEN MIN(s.cluster) ELSE NULL END AS cluster,
                       CASE WHEN COUNT(DISTINCT s.workspace_id) = 1 AND COUNT(DISTINCT s.semester) = 1
                            THEN MIN(s.semester) ELSE NULL END AS semester
                  FROM additional_classes AS a
                  CROSS JOIN LATERAL json_array_elements_text(
                      CASE WHEN json_typeof(a.section_ids) = 'array'
                           THEN a.section_ids ELSE '[]'::json END
                  ) AS sid(value)
                  JOIN sections AS s ON s.id = CASE
                      WHEN sid.value ~ '^[0-9]+$' THEN sid.value::integer
                      ELSE NULL
                  END
                 GROUP BY a.id
            )
            UPDATE additional_classes AS a
               SET workspace_id = CASE WHEN o.workspace_count = 1 THEN o.workspace_id ELSE o.existing_workspace_id END,
                   department_id = COALESCE(a.department_id, o.department_id),
                   cluster = COALESCE(a.cluster, o.cluster),
                   semester = COALESCE(a.semester, o.semester)
              FROM owners AS o
             WHERE a.id = o.id
        """))

        # Remove legacy global uniqueness. Recreate uniqueness within the
        # correct tenant/owner scope instead.
        _drop_index_if_exists(conn, "ix_departments_code", warned, current_user)
        _drop_constraint_if_exists(conn, "departments", "departments_code_key", warned, current_user)
        _drop_constraint_if_exists(conn, "subjects", "subjects_subject_code_key", warned, current_user)
        _drop_index_if_exists(conn, "ix_subjects_subject_code", warned, current_user)
        _drop_constraint_if_exists(conn, "teaching_assignments", "uq_teaching_assignment", warned, current_user)
        _drop_index_if_exists(conn, "uq_faculty_email", warned, current_user)
        _drop_index_if_exists(conn, "uq_subject_workspace_department_code", warned, current_user)
        _drop_index_if_exists(conn, "uq_subject_workspace_department_name", warned, current_user)
        _drop_index_if_exists(conn, "uq_lab_workspace_department_name", warned, current_user)

        _create_index_if_missing(
            conn,
            "ix_users_workspace_id",
            "CREATE INDEX ix_users_workspace_id ON users (workspace_id)",
            warned,
            current_user,
        )
        _create_index_if_missing(
            conn,
            "ix_sections_owner_term",
            "CREATE INDEX ix_sections_owner_term ON sections (workspace_id, department_id, cluster, semester)",
            warned,
            current_user,
        )
        _create_index_if_missing(
            conn,
            "ix_saved_timetables_owner_term",
            "CREATE INDEX ix_saved_timetables_owner_term ON saved_timetables (workspace_id, department_id, cluster, academic_year, semester, is_archived)",
            warned,
            current_user,
        )
        _create_index_if_missing(
            conn,
            "ix_additional_classes_owner_time",
            "CREATE INDEX ix_additional_classes_owner_time ON additional_classes (workspace_id, department_id, day, time, status)",
            warned,
            current_user,
        )

        unique_index_specs = (
            (
                "uq_faculty_workspace_email",
                """
                SELECT 1 FROM faculty
                 WHERE email IS NOT NULL AND btrim(email) <> ''
                 GROUP BY workspace_id, lower(btrim(email))
                HAVING COUNT(*) > 1 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_faculty_workspace_email
                    ON faculty (workspace_id, lower(btrim(email)))
                 WHERE email IS NOT NULL AND btrim(email) <> ''
                """,
                "Duplicate faculty emails preserved; scoped email index skipped.",
            ),
            (
                "uq_department_workspace_code",
                """
                SELECT 1 FROM departments
                 GROUP BY workspace_id, lower(code)
                HAVING COUNT(*) > 1 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_department_workspace_code
                    ON departments (workspace_id, lower(code))
                """,
                "Duplicate department codes preserved; scoped uniqueness index skipped.",
            ),
            (
                "uq_subject_workspace_shared_code",
                """
                SELECT 1 FROM subjects WHERE department_id IS NULL
                 GROUP BY workspace_id, upper(subject_code)
                HAVING COUNT(*) > 1 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_subject_workspace_shared_code
                    ON subjects (workspace_id, upper(subject_code))
                 WHERE department_id IS NULL
                """,
                "Duplicate shared subject codes preserved; scoped uniqueness index skipped.",
            ),
            (
                "uq_subject_ws_dept_shared_code",
                """
                SELECT 1 FROM subjects WHERE department_id IS NOT NULL AND cluster IS NULL
                 GROUP BY workspace_id, department_id, upper(subject_code)
                HAVING COUNT(*) > 1 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_subject_ws_dept_shared_code
                    ON subjects (workspace_id, department_id, upper(subject_code))
                 WHERE department_id IS NOT NULL AND cluster IS NULL
                """,
                "Duplicate dept-shared subject codes preserved; uniqueness index skipped.",
            ),
            (
                "uq_subject_ws_dept_cluster_code",
                """
                SELECT 1 FROM subjects WHERE department_id IS NOT NULL AND cluster IS NOT NULL
                 GROUP BY workspace_id, department_id, cluster, upper(subject_code)
                HAVING COUNT(*) > 1 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_subject_ws_dept_cluster_code
                    ON subjects (workspace_id, department_id, cluster, upper(subject_code))
                 WHERE department_id IS NOT NULL AND cluster IS NOT NULL
                """,
                "Duplicate cluster subject codes preserved; uniqueness index skipped.",
            ),
            (
                "uq_subject_workspace_shared_name",
                """
                SELECT 1 FROM subjects WHERE department_id IS NULL
                 GROUP BY workspace_id, lower(subject_name)
                HAVING COUNT(*) > 1 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_subject_workspace_shared_name
                    ON subjects (workspace_id, lower(subject_name))
                 WHERE department_id IS NULL
                """,
                "Duplicate shared subject names preserved; shared name index skipped.",
            ),
            (
                "uq_subject_ws_dept_shared_name",
                """
                SELECT 1 FROM subjects WHERE department_id IS NOT NULL AND cluster IS NULL
                 GROUP BY workspace_id, department_id, lower(subject_name)
                HAVING COUNT(*) > 1 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_subject_ws_dept_shared_name
                    ON subjects (workspace_id, department_id, lower(subject_name))
                 WHERE department_id IS NOT NULL AND cluster IS NULL
                """,
                "Duplicate dept-shared subject names preserved; name index skipped.",
            ),
            (
                "uq_subject_ws_dept_cluster_name",
                """
                SELECT 1 FROM subjects WHERE department_id IS NOT NULL AND cluster IS NOT NULL
                 GROUP BY workspace_id, department_id, cluster, lower(subject_name)
                HAVING COUNT(*) > 1 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_subject_ws_dept_cluster_name
                    ON subjects (workspace_id, department_id, cluster, lower(subject_name))
                 WHERE department_id IS NOT NULL AND cluster IS NOT NULL
                """,
                "Duplicate cluster subject names preserved; name index skipped.",
            ),
            (
                "uq_lab_ws_dept_shared_name",
                """
                SELECT 1 FROM labs WHERE department_id IS NOT NULL AND cluster IS NULL
                 GROUP BY workspace_id, department_id, lower(lab_name)
                HAVING COUNT(*) > 1 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_lab_ws_dept_shared_name
                    ON labs (workspace_id, department_id, lower(lab_name))
                 WHERE department_id IS NOT NULL AND cluster IS NULL
                """,
                "Duplicate dept-shared lab names preserved; scoped lab name index skipped.",
            ),
            (
                "uq_lab_ws_dept_cluster_name",
                """
                SELECT 1 FROM labs WHERE department_id IS NOT NULL AND cluster IS NOT NULL
                 GROUP BY workspace_id, department_id, cluster, lower(lab_name)
                HAVING COUNT(*) > 1 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_lab_ws_dept_cluster_name
                    ON labs (workspace_id, department_id, cluster, lower(lab_name))
                 WHERE department_id IS NOT NULL AND cluster IS NOT NULL
                """,
                "Duplicate cluster lab names preserved; scoped lab name index skipped.",
            ),
            (
                "uq_lab_workspace_shared_name",
                """
                SELECT 1 FROM labs
                 GROUP BY workspace_id, department_id, lower(lab_name)
                HAVING COUNT(*) > 1 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_lab_workspace_shared_name
                    ON labs (workspace_id, lower(lab_name))
                 WHERE department_id IS NULL
                """,
                "Duplicate lab names preserved; scoped lab name index skipped.",
            ),
            (
                "uq_room_workspace_shared_name",
                """
                SELECT 1 FROM rooms WHERE department_id IS NULL
                 GROUP BY workspace_id, lower(room_name)
                HAVING COUNT(*) > 1 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_room_workspace_shared_name
                    ON rooms (workspace_id, lower(room_name))
                 WHERE department_id IS NULL
                """,
                "Duplicate shared room names preserved; shared room name index skipped.",
            ),
            (
                "uq_room_workspace_department_name",
                """
                SELECT 1 FROM rooms WHERE department_id IS NOT NULL
                 GROUP BY workspace_id, department_id, lower(room_name)
                HAVING COUNT(*) > 1 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_room_workspace_department_name
                    ON rooms (workspace_id, department_id, lower(room_name))
                 WHERE department_id IS NOT NULL
                """,
                "Duplicate department room names preserved; department room name index skipped.",
            ),
            (
                "uq_teaching_assignment_scoped",
                """
                SELECT 1 FROM teaching_assignments
                 GROUP BY workspace_id, academic_year, parity, section_id, subject_name, kind
                HAVING COUNT(*) > 1 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_teaching_assignment_scoped
                    ON teaching_assignments (workspace_id, academic_year, parity, section_id, subject_name, kind)
                """,
                "Duplicate teaching assignments preserved; scoped uniqueness index skipped.",
            ),
            (
                "uq_section_department_cluster_term_name",
                """
                SELECT 1
                  FROM sections
                 GROUP BY workspace_id, department_id, cluster, semester, lower(section_name)
                HAVING COUNT(*) > 1
                 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_section_department_cluster_term_name
                    ON sections (workspace_id, department_id, cluster, semester, lower(section_name))
                 WHERE department_id IS NOT NULL
                """,
                "Existing duplicate section identities found; preserved them and skipped section unique indexes.",
            ),
            (
                "uq_section_shared_cluster_term_name",
                """
                SELECT 1
                  FROM sections
                 GROUP BY workspace_id, department_id, cluster, semester, lower(section_name)
                HAVING COUNT(*) > 1
                 LIMIT 1
                """,
                """
                CREATE UNIQUE INDEX uq_section_shared_cluster_term_name
                    ON sections (workspace_id, cluster, semester, lower(section_name))
                 WHERE department_id IS NULL
                """,
                "Existing duplicate section identities found; preserved them and skipped section unique indexes.",
            ),
        )
        for index_name, dup_sql, create_sql, dup_msg in unique_index_specs:
            if _has_index(conn, index_name):
                continue
            if not conn.execute(text(dup_sql)).first():
                _run_optional_ddl(
                    conn, create_sql, f"create unique index {index_name}", warned, current_user
                )
            else:
                print(f"[MIGRATION] {dup_msg}")

        # Add referential integrity foreign keys where existing rows have valid targets.
        fk_specs = (
            ("saved_timetables", "fk_saved_timetables_section_id", "section_id", "sections", "id", "ON DELETE RESTRICT"),
            ("saved_timetables", "fk_saved_timetables_room_id", "room_id", "rooms", "id", "ON DELETE RESTRICT"),
            ("teaching_assignments", "fk_teaching_assignments_section_id", "section_id", "sections", "id", "ON DELETE CASCADE"),
            ("audit_logs", "fk_audit_logs_performed_by_user_id", "performed_by_user_id", "users", "id", "ON DELETE SET NULL"),
        )
        for table, constraint_name, col, ref_table, ref_col, on_delete in fk_specs:
            if _has_constraint(conn, table, constraint_name):
                continue
            orphans = conn.execute(text(f"""
                SELECT 1 FROM {table} AS child
                 WHERE child.{col} IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM {ref_table} AS parent WHERE parent.{ref_col} = child.{col})
                 LIMIT 1
            """)).first()
            if not orphans:
                _run_optional_ddl(
                    conn,
                    f"""
                    ALTER TABLE {table}
                    ADD CONSTRAINT {constraint_name}
                    FOREIGN KEY ({col}) REFERENCES {ref_table}({ref_col}) {on_delete}
                    """,
                    f"add foreign key {table}.{constraint_name}",
                    warned,
                    current_user,
                )
            else:
                print(f"[MIGRATION] Orphaned {table}.{col} rows found; preserved them and skipped {constraint_name}.")
