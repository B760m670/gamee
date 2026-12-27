# gamee

Ветка `codex/spirit-independent-network` содержит экспериментальную независимую сеть. Названия Spirit Node, SpiritChat и Spirit Core рабочие. Эта ветка не обновляет приложения в каналах LiveContainer или Android.

- [Аудит и план перехода](docs/network-audit.md)
- [Установка узла, подключение телефонов и фоновый запуск](docs/spirit-node.md)
- [Архитектура, API, ограничения и миграция](docs/independent-network.md)
- [Проверки и результаты](docs/network-verification.md)

Для первого запуска на новой машине нужны актуальный Rust stable и системный компоновщик.

```sh
cargo build --manifest-path packages/relay-node/Cargo.toml --release --locked --bin spirit-node
packages/relay-node/target/release/spirit-node --data-dir ./node-a --port 41417
```

Чтобы завести отдельную сеть, передайте другому участнику доступный адрес первого узла с его Peer ID. Установка без известных соседей и без локального обнаружения останется изолированной.
