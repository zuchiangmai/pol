# City Board

City coordinators can test and enable public routines, review tasks with the assigned assistant and inspect charges in one place. Install the workflow service on the city host. Open City Board in the same city with a coordinator account. The device keeps no persistent copies of work groups or public spending.

The workflow service validates membership, current revisions and active grants for each request. Board commands take the same inputs in the app and CLI. Use `pol board snapshot --cityId <city-did>` to read the current record IDs and revisions. A draft must pass a preview before enabling. A command that requires approval needs an explicit confirmation.

The schedule and output presentation helpers in `src/client/presentation.ts` are adapted from [dsh-kanban](https://github.com/alpacachen/dsh-kanban/blob/c2bd39253bd0992bfb994a3a0312824a9f9ad936/src/client/lib/workflow-presentation.ts). The diagram adapts the stage and return-target design from WorkflowDiagram to the native Pol layout. See [MIT license](LICENSE.dsh-kanban).
