# gamee

Ветка `codex/spirit-independent-network` содержит экспериментальную независимую сеть. Названия Spirit Node, SpiritChat и Spirit Core рабочие. Пробные сборки SpiritChat из этой ветки не публикуются автоматически в каналах LiveContainer и Android. У [Spirit Node для Android](https://github.com/B760m670/gamee/releases/tag/spirit-node-android) отдельный канал.

Для переписки на телефоне достаточно SpiritChat. Приложение находит соседей в общей сети и повторно подключается к знакомым устройствам. Отдельный Spirit Node устанавливают операторы, которые хотят поддерживать сеть. Для первого контакта через интернет нужен хотя бы один достижимый путь. В [общем списке](packages/p2p-core/operator-seeds.txt) пока нет проверенных адресов.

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
