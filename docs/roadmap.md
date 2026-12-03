# Resume Board 업데이트 로드맵

## 현재 범위

- 작업 개요에 다음 할 일과 실행 명령을 먼저 배치했다. 모바일에서는 긴 인계 문서에서도 명령과 복사 버튼을 먼저 볼 수 있다.
- 에이전트 탭은 대기 우선 목록으로 열리고 관계도로 전환할 수 있다. 모바일 상세는 선택한 행 바로 아래에 표시된다. 상태 필터, 워크트리 선택, 역할 심벌, 상태 기록과 테마를 제공한다. [README](../README.md)

## 수정할 부분

| 우선순위 | 항목 | 완료 기준 |
|---|---|---|
| 높음 | 동시 등록 테스트의 기대 경로 정규화 | 일반 경로와 심볼릭 링크를 경유한 임시 경로에서 같은 테스트 통과. [#1](https://github.com/utf-404/resume-board/issues/1) |
| 높음 | Windows·macOS Codex 연결 확인 | 앱 서버 버전, 등록 경로 필터, 부모·하위 관계, 연결이 불가능할 때의 안내를 실제 환경에서 확인하고 지원 범위 갱신. [#2](https://github.com/utf-404/resume-board/issues/2) |

## 보완 후보

1. **동시 조회 비용 측정.** 현재 동시 요청은 데몬 탐색 명령을 공유한다. 같은 프로젝트를 여러 탭에서 볼 때 측정값이 증가하면, 계정·워크스페이스 및 데몬 전환을 검증할 수 있는 범위에서 세션 응답 공유를 검토한다. [Agent Deck 상태 피드 사례](https://github.com/asheshgoplani/agent-deck/releases/tag/v1.16.42)
2. **상태 변경 이벤트 검증.** 별도 관찰 연결이 세션을 재개하지 않고 상태 변경 알림을 받을 수 있는지 확인한다. 연결 복구 시 전체 목록을 다시 조회해 결과를 맞출 수 있어야 한다. [Codex 상태 변경 알림](https://learn.chatgpt.com/docs/app-server#track-thread-status-changes)
3. **선택형 시각화.** 세션이 많은 실제 프로젝트에서 트리와 목록으로 찾기 어려운 정보가 확인되면 시각화를 추가한다. 현재의 역할·관계·상태를 재사용하고 모바일과 키보드에서도 같은 정보를 찾을 수 있어야 한다. [Agent Office](https://github.com/NosytLabs/agent-office) · [Agent Flow](https://github.com/patoles/agent-flow#features) · [Pixel Agents](https://github.com/pixel-agents-hq/pixel-agents)
