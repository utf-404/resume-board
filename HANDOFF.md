# Resume Board 작업 인계

## 작업 목표와 완료 조건

- 등록 프로젝트에서 인계·Git 변경사항·Codex 세션을 조회하고, 현재 기능과 후속 작업을 문서로 정리한다.

## 완료한 작업과 변경 파일

- 목록 경량화, 인계 요약 및 새로고침 회귀 수정. 목록은 경로와 수정 시각을 우선 읽고, 인계 원문과 Git 상태는 선택한 프로젝트에서 조회한다.
- 에이전트 관계도·역할 심벌·상태 필터, 워크트리 선택, 페이지 내 상태 기록, 시스템·라이트·다크 테마 구현. 조회 범위는 현재 계정의 등록 프로젝트와 선택한 워크트리다.
- 관련 기능과 회귀 테스트를 `8cccee8`에 정리했다. [실행·사용법](README.md) · [재현과 해결 기록](docs/known-issues.md)

## 실행한 검증과 결과

- Ubuntu에서 Python 테스트 39개, Chrome 테스트 5개 통과. 인계 파싱, 동시 등록, 워크트리, 필터·상태 기록, 테마 저장, 카드와 범례의 일치를 확인했다.
- Ubuntu에서 Codex CLI 0.172.0과 앱 서버 0.173.0의 실제 메인·하위 관계와 유휴 전환을 확인했다. 320px·390px·1440px에서 두 테마와 카드 상세를 검증했다. 승인·입력 대기 표시는 모의 응답으로 검사했다.
- 심볼릭 링크를 `TMPDIR`로 지정하면 동시 등록 테스트의 경로 비교에서 실패한다. 실제 저장은 성공했다. [#1](https://github.com/utf-404/resume-board/issues/1)
- 기존 Windows 실행에서 프로젝트 등록과 인계 조회를 확인했다. 이번 에이전트 탭의 Windows·macOS 실제 연결은 후속 검증 범위다. [#2](https://github.com/utf-404/resume-board/issues/2)

## 남은 작업 순서

- [ ] 동시 등록 테스트에서 기대 경로를 정규화한다. [#1](https://github.com/utf-404/resume-board/issues/1)
- [ ] Windows·macOS에서 앱 서버 연결과 세션 조회를 검증한다. [#2](https://github.com/utf-404/resume-board/issues/2)
- [ ] 목록 조회 비용을 측정한 뒤 세션 응답 공유와 이벤트 기반 갱신을 검토한다. [로드맵](docs/roadmap.md)

## 다음 실행 명령

```bash
./start.sh
```

```powershell
py -3 server.py
```
