SETUP DID NOT FINISH. CommandSlate prepares each new checkout before you start
(copying its local files, fetching its packages, running its setup commands),
and in these something did not finish:
{{lines}}
Where a step failed or was not run, do it yourself in that checkout before you
build, test or format, or the first command will fail on something that is
simply not there yet. Where a step is still waiting or running, leave it to
CommandSlate: running it twice in the same folder breaks both.
