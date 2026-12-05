.PHONY: lint format typecheck test test-frontend test-malloy check

lint:
	uv run ruff check python tests
	uv run ruff format --check python tests

format:
	uv run ruff check --fix python tests
	uv run ruff format python tests

typecheck:
	uv run ty check python/dot_apps tests

test:
	uv run pytest -q
	uv run dot-app doctor ./examples
	uv run dot-app validate --execute ./examples

test-frontend:
	cd packages/components && bun run test:unit

test-malloy:
	cd packages/malloy-engine && npm test

check:
	uv lock --check
	$(MAKE) lint
	$(MAKE) typecheck
	$(MAKE) test
	$(MAKE) test-frontend
	$(MAKE) test-malloy
