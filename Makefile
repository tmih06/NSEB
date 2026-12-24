
.PHONY: help sync-sources install dev start serve serve-down test clean

SEB_LINUX_DIR := seb-linux
SEB_SERVER_DIR := seb-server

SEB_SERVER_REPO := https://github.com/SafeExamBrowser/seb-server.git

help:
	@printf '%s\n' \
		'Available targets:' \
		'  make sync-sources - clone seb-server local test tree if missing' \
		'  make install  - install seb-linux dependencies' \
		'  make dev      - install deps and launch LSEB (hot reload)' \
		'  make start    - launch LSEB from the root project' \
		'  make serve    - rebuild and boot a fresh seb-server local test exam stack' \
		'  make serve-down - stop and remove the seb-server local test stack' \
		'  make test     - run LSEB tests' \
		'  make clean    - remove seb-linux build artifacts and node_modules'

sync-sources:
	@test -d $(SEB_LINUX_DIR) || { printf '%s\n' 'Missing seb-linux in project root.'; exit 1; }
	@test -d $(SEB_SERVER_DIR) || git clone --depth 1 $(SEB_SERVER_REPO) $(SEB_SERVER_DIR)

install: sync-sources
	bun install --cwd $(SEB_LINUX_DIR)

dev: install
	bun run --cwd $(SEB_LINUX_DIR) dev

start:
	bun run --cwd $(SEB_LINUX_DIR) start

serve:
	./scripts/serve-local-test.sh

serve-down:
	docker compose -f $(SEB_SERVER_DIR)/local-test/docker-compose.yml down -v --remove-orphans

test:
	bun test --cwd $(SEB_LINUX_DIR)

clean:
	rm -rf $(SEB_LINUX_DIR)/node_modules $(SEB_LINUX_DIR)/dist $(SEB_LINUX_DIR)/dist-renderer $(SEB_LINUX_DIR)/dist-electron
