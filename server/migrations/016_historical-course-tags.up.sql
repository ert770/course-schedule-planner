CREATE TABLE IF NOT EXISTS `Historical_Course_Tags` (
  `course_code` VARCHAR(45) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '正式課號；與 Courses.subid3、Course_Syllabi.course_code 同一套',
  `academic_year` SMALLINT UNSIGNED NOT NULL COMMENT '民國學年，例如 113',
  `semester` TINYINT UNSIGNED NOT NULL COMMENT '1：上學期；2：下學期',
  `course_name` VARCHAR(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '課名（來自 114-2 班次或課綱檔名）',
  `rag_tag` JSON NOT NULL COMMENT '標準標籤陣列，與 Course_Sections.rag_tag 相同格式',
  `tag_source` VARCHAR(32) NOT NULL COMMENT 'reuse_114_2／section_intersection／regenerated／name_match／semantic_match',
  `source_ref` VARCHAR(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '出處：114-2 班次、課綱鍵或沿用自哪門課',
  `generation_version` VARCHAR(64) NOT NULL COMMENT '產生批次，例如 historical-rag-tags-2026-11-28',
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`course_code`, `academic_year`, `semester`)
)
